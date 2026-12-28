package top.izuna.foliamajor.android.source

// 原生全屏 WebView 音源登录弹窗控制器，聚合宿主生命周期、WebView 崩溃恢复与后台 Cookie 轮询。
import android.annotation.SuppressLint
import android.app.Activity
import android.content.ClipboardManager
import android.content.Context
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.drawable.ColorDrawable
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.Message
import android.util.Log
import android.util.TypedValue
import android.view.View
import android.view.ViewGroup
import android.view.Window
import android.webkit.CookieManager
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.EditText
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.ProgressBar
import android.widget.TextView
import androidx.activity.ComponentDialog
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.view.ContextThemeWrapper
import androidx.core.os.ConfigurationCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.webkit.WebSettingsCompat
import androidx.webkit.WebViewFeature
import top.izuna.foliamajor.android.DEFAULT_SDK_INT_PROVIDER
import top.izuna.foliamajor.android.EdgeToEdgeWindowPolicy
import top.izuna.foliamajor.android.MainActivity
import top.izuna.foliamajor.android.R
import top.izuna.foliamajor.android.SdkIntProvider
import top.izuna.foliamajor.android.SystemThemeStateTracker
import top.izuna.foliamajor.android.isAtLeastSdk
import java.lang.ref.WeakReference
import java.util.Locale
import java.util.concurrent.ExecutorService
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.ThreadFactory
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

data class SourceExternalAppInfo(
    val sourceId: String,
    val displayName: String,
    val packageName: String,
    val loginUrl: String,
)

/**
 * Registry of official Android companion apps and external login URLs for bundled streaming sources.
 */
object SourceExternalAppRegistry {
    private val entries = linkedMapOf(
        "bandcamp" to SourceExternalAppInfo(
            sourceId = "bandcamp",
            displayName = "Bandcamp",
            packageName = "com.bandcamp.android",
            loginUrl = "https://bandcamp.com/login",
        ),
        "soundcloud" to SourceExternalAppInfo(
            sourceId = "soundcloud",
            displayName = "SoundCloud",
            packageName = "com.soundcloud.android",
            loginUrl = "https://soundcloud.com/signin",
        ),
    )

    fun all(): List<SourceExternalAppInfo> = entries.values.toList()

    fun get(sourceId: String): SourceExternalAppInfo? = entries[sourceId.trim().lowercase(Locale.US)]
}

/**
 * Full-screen native Android modal dialog hosting a WebView for user-driven source login
 * (e.g. Bandcamp email verification, SoundCloud Google/Apple OAuth popup).
 *
 * Key guarantees:
 * - Multi-window OAuth popup support (`onCreateWindow` / `onCloseWindow`) with shared `CookieManager`
 *   and clean mobile Chrome User-Agent (never sends `; wv)` which Google rejects with 403).
 * - Custom scheme (`intent://`, `bandcamp://`, `soundcloud://`) interception to prevent blank error pages.
 * - Inline native error / fallback guidance banner with one-tap external browser open.
 * - Automatic CookieManager flush + re-check + clipboard verification link detection on Activity resume,
 *   plus manual Paste Verification Link, Refresh/Check Login, and Android `ACTION_SEND` share delivery.
 */
class SourceWebViewLoginDialog(
    private val activity: Activity,
    private val policy: SourceProxyPolicy,
    private val secretStore: AndroidSourceSecretStore,
    private val initialUrl: String? = null,
    private val clearExistingCookies: Boolean = initialUrl.isNullOrBlank(),
    private val ioExecutor: ExecutorService = DEFAULT_IO_EXECUTOR,
    private val sdkIntProvider: SdkIntProvider = DEFAULT_SDK_INT_PROVIDER,
    private val credentialCommitter: (sourceId: String, rawCookie: String) -> Unit = { sourceId, rawCookie ->
        secretStore.saveCookie(sourceId, rawCookie)
    },
    private val credentialRollbacker: (sourceId: String) -> Unit = { sourceId ->
        secretStore.clearCookie(sourceId)
    },
    private val onFinished: (authenticated: Boolean, cancelled: Boolean) -> Unit,
) {
    private val mainHandler = Handler(Looper.getMainLooper())
    internal var mainDispatcher: (Runnable) -> Unit = { mainHandler.post(it) }
    internal var mainDelayedDispatcher: (Runnable, Long) -> Unit = { runnable, delayMs ->
        mainHandler.postDelayed(runnable, delayMs)
    }
    internal var mainCallbacksRemover: (Runnable) -> Unit = { runnable ->
        mainHandler.removeCallbacks(runnable)
    }
    internal var legacySystemBarColorSetter: ((Int, Int) -> Unit)? = null
    internal var contrastEnforcementDisabler: (() -> Unit)? = null
    internal var displayCutoutModeSetter: ((Int) -> Unit)? = null
    internal var backCallbackEnabledSetter: ((Boolean) -> Unit)? = null
    internal var mainAllCallbacksRemover: () -> Unit = {
        mainHandler.removeCallbacksAndMessages(null)
    }
    internal var cookieReader: (String) -> String? = { url -> CookieManager.getInstance().getCookie(url) }
    internal var cookieFlusher: () -> Unit = { CookieManager.getInstance().flush() }
    internal var activeUrlProvider: () -> String = { popupWebView?.url ?: webView?.url.orEmpty() }
    internal var lastErrorBannerMessage: String? = null
    private val persistGuard = SourceWebLoginPersistGuard()
    private val checkingCookiesState = AtomicBoolean(false)
    private val pollingActiveState = AtomicBoolean(false)

    internal val isDestroyed: Boolean
        get() = persistGuard.isSettled

    internal val persistingCookie: Boolean
        get() = persistGuard.isPersisting

    internal val isCheckingCookies: Boolean
        get() = checkingCookiesState.get()

    internal val isPollingActive: Boolean
        get() = pollingActiveState.get()

    private var dialog: ComponentDialog? = null
    private var backPressedCallback: OnBackPressedCallback? = null
    private var dialogPalette: SourceWebLoginDialogPalette = SourceWebLoginDialogPalette.DARK
    private var viewBinding: SourceWebLoginDialogViewBinding? = null
    private var lastConfigState: LoginDialogConfigState? = null
    private var currentLocale: Locale = Locale.getDefault()
    private var isVerificationStepHint: Boolean = false
    private var pasteLinkDialog: AlertDialog? = null
    private var hostLifecycleObserver: DefaultLifecycleObserver? = null
    private var webContainer: FrameLayout? = null
    private var webView: WebView? = null
    private var popupWebView: WebView? = null
    private var progressBar: ProgressBar? = null
    private var backBtn: TextView? = null
    private var hintBanner: LinearLayout? = null
    private var hintTextView: TextView? = null
    private var clipboardBanner: LinearLayout? = null
    private var clipboardBannerText: TextView? = null
    private var errorBanner: LinearLayout? = null
    private var errorBannerText: TextView? = null
    private var errorEmailFallbackBtn: TextView? = null

    private var mainRenderProcessGoneCount = 0
    private var pollRunnable: Runnable? = null
    private var soundCloudUpsellWatchdog: Runnable? = null
    private var googleBlockCheckRunnable: Runnable? = null
    private var soundCloudDesktopFallbackAttempted = false
    private var lastDetectedClipboardUrl: String? = null
    private var lastOfferedClipboardUrl: String? = null
    private var lastPausedAtMs: Long = 0L

    val sourceId: String
        get() = policy.sourceId

    fun isAttachedTo(host: Activity): Boolean = activity === host

    fun isHostAlive(): Boolean = !activity.isFinishing && !activity.isDestroyed

    internal fun isActiveForWork(): Boolean = !isDestroyed && isHostAlive()

    private fun dispatchToMain(action: () -> Unit) {
        mainDispatcher(Runnable { action() })
    }

    /**
     * Submits a background IO task to [ioExecutor] with lifecycle and rejection protection:
     * - Refuses submission when the dialog is destroyed, the host Activity is dead, or [ioExecutor] is shut down.
     * - Catches [RejectedExecutionException] so pool saturation or shutdown never crashes the app.
     * - Re-checks active state when the queued task begins running, invoking [onRejected] instead of [task]
     *   if teardown happened while the task was waiting in the queue.
     */
    internal fun submitIoTask(
        taskName: String,
        onRejected: (() -> Unit)? = null,
        task: () -> Unit,
    ): Boolean {
        if (!isActiveForWork() || ioExecutor.isShutdown) {
            onRejected?.invoke()
            return false
        }
        return try {
            ioExecutor.execute {
                if (!isActiveForWork()) {
                    onRejected?.invoke()
                    return@execute
                }
                task()
            }
            true
        } catch (err: RejectedExecutionException) {
            Log.w(
                TAG,
                "[SourceWebViewLoginDialog] Rejected IO task=$taskName for ${policy.sourceId}: ${err.javaClass.simpleName}",
            )
            onRejected?.invoke()
            false
        }
    }

    fun dismiss() {
        finish(authenticated = false, cancelled = true)
    }

    internal fun activateHostBinding() {
        val existing = activeDialog
        if (existing != null && existing !== this) {
            existing.dismiss()
        }
        attachHostLifecycleObserver()
        setActiveDialog(this)
    }

    private fun attachHostLifecycleObserver() {
        val lifecycleOwner = activity as? LifecycleOwner ?: return
        if (hostLifecycleObserver != null) return
        val observer = object : DefaultLifecycleObserver {
            override fun onDestroy(owner: LifecycleOwner) {
                finish(authenticated = false, cancelled = true)
            }
        }
        hostLifecycleObserver = observer
        lifecycleOwner.lifecycle.addObserver(observer)
    }

    private fun detachHostLifecycleObserver() {
        val observer = hostLifecycleObserver ?: return
        hostLifecycleObserver = null
        (activity as? LifecycleOwner)?.lifecycle?.removeObserver(observer)
    }

    private fun dismissPasteLinkDialog() {
        val alert = pasteLinkDialog ?: return
        pasteLinkDialog = null
        try {
            alert.dismiss()
        } catch (_: Exception) {
            // Nested paste dialog already dismissed or detached.
        }
    }

    private val isZh: Boolean
        get() = SourceWebLoginPolicy.isChineseLocale(currentLocale)

    private fun localized(zh: String, en: String): String = if (isZh) zh else en

    private fun resolveLocaleFromConfig(newConfig: Configuration? = null): Locale {
        val fromNew = newConfig?.let { runCatching { ConfigurationCompat.getLocales(it)[0] }.getOrNull() }
        if (fromNew != null) return fromNew
        val fromActivity = activity.resources?.configuration?.let {
            runCatching { ConfigurationCompat.getLocales(it)[0] }.getOrNull()
        }
        return fromActivity ?: Locale.getDefault()
    }

    internal fun resolveDialogIsDaylight(newConfig: Configuration? = null): Boolean {
        val mainActivity = activity as? MainActivity
        if (mainActivity != null) {
            return mainActivity.getSystemThemeSnapshot().effectiveIsDaylight
        }
        val uiMode = newConfig?.uiMode
            ?: activity.resources?.configuration?.uiMode
            ?: SystemThemeStateTracker.UI_MODE_NIGHT_UNDEFINED
        return SystemThemeStateTracker.resolveSystemIsDaylight(uiMode, defaultDaylight = false)
    }

    /** 响应宿主配置、多窗口或应用内深浅色主题切换，实时刷新当前展示的登录弹窗外观、文案与安全区。 */
    fun onHostConfigurationChanged(
        newConfig: Configuration? = null,
        isInMultiWindowMode: Boolean = false,
    ) {
        if (!isActiveForWork()) return
        val binding = viewBinding
        val activeDialogWindow = dialog?.window
        if (binding == null && activeDialogWindow == null) return

        val effectiveIsDaylight = resolveDialogIsDaylight(newConfig)
        val targetLocale = resolveLocaleFromConfig(newConfig)
        val decision = SourceWebLoginPolicy.resolveDialogConfigRefresh(
            previous = lastConfigState,
            sourceId = policy.sourceId,
            effectiveIsDaylight = effectiveIsDaylight,
            locale = targetLocale,
            isInMultiWindowMode = isInMultiWindowMode,
            forceRefresh = newConfig != null,
        )
        currentLocale = targetLocale
        dialogPalette = decision.nextState.palette
        lastConfigState = decision.nextState

        if (!decision.shouldRefreshUi) return

        val guidanceHint = if (isVerificationStepHint) {
            buildVerificationStepGuidanceHint()
        } else {
            buildGuidanceHint(policy.sourceId)
        }
        if (binding != null) {
            SourceWebLoginDialogView.applyThemeAndLocale(
                activity = activity,
                binding = binding,
                palette = dialogPalette,
                displayName = policy.displayName,
                guidanceHint = guidanceHint,
                isVerificationStepHint = isVerificationStepHint,
                localized = ::localized,
            )
            if (lastDetectedClipboardUrl != null) {
                binding.clipboardBannerText.text = localized(
                    "检测到 ${policy.displayName} 验证链接，点此在软件内打开完成登录",
                    "${policy.displayName} verification link detected — tap to open in app",
                )
            } else {
                binding.clipboardBannerText.text = localized(
                    "检测到验证链接，点此在软件内打开完成登录",
                    "Verification link detected — tap to open in app",
                )
            }
        }
        if (activeDialogWindow != null) {
            activeDialogWindow.setLayout(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            )
            configureDialogWindowEdgeToEdge(activeDialogWindow, effectiveIsDaylight)
        }
        webView?.setBackgroundColor(decision.nextState.mainWebViewBackgroundColorInt)
        if (binding != null) {
            ViewCompat.requestApplyInsets(binding.root)
        }
    }

    internal fun syncBackInterceptionState(
        hasPopupWebView: Boolean = popupWebView != null,
        popupCanGoBack: Boolean = popupWebView?.canGoBack() == true,
        mainCanGoBack: Boolean = webView?.canGoBack() == true,
    ): Boolean {
        val shouldIntercept = SourceWebLoginPolicy.shouldInterceptBackGesture(
            hasPopupWebView = hasPopupWebView,
            popupCanGoBack = popupCanGoBack,
            mainCanGoBack = mainCanGoBack,
        )
        val customSetter = backCallbackEnabledSetter
        if (customSetter != null) {
            customSetter(shouldIntercept)
        } else {
            backPressedCallback?.isEnabled = shouldIntercept
        }
        return shouldIntercept
    }

    @SuppressLint("SetJavaScriptEnabled")
    fun show() {
        if (!isActiveForWork()) {
            finish(authenticated = false, cancelled = true)
            return
        }
        activateHostBinding()
        currentLocale = resolveLocaleFromConfig(null)
        isVerificationStepHint = false
        val isDaylight = resolveDialogIsDaylight()
        val initialDecision = SourceWebLoginPolicy.resolveDialogConfigRefresh(
            previous = null,
            sourceId = policy.sourceId,
            effectiveIsDaylight = isDaylight,
            locale = currentLocale,
            isInMultiWindowMode = activity.isInMultiWindowMode,
        )
        dialogPalette = initialDecision.nextState.palette
        lastConfigState = initialDecision.nextState
        val dlg = object : ComponentDialog(activity, R.style.AppTheme_FullScreenDialog) {
            override fun onWindowFocusChanged(hasFocus: Boolean) {
                super.onWindowFocusChanged(hasFocus)
                if (hasFocus) {
                    if (isActiveForWork()) {
                        onHostResumed()
                    }
                } else {
                    lastPausedAtMs = System.currentTimeMillis()
                }
            }

            override fun onDetachedFromWindow() {
                super.onDetachedFromWindow()
                finish(authenticated = false, cancelled = true)
            }
        }
        dlg.requestWindowFeature(Window.FEATURE_NO_TITLE)
        dlg.setCancelable(true)
        val callback = object : OnBackPressedCallback(false) {
            override fun handleOnBackPressed() {
                handleBackAction()
            }
        }
        backPressedCallback = callback
        dlg.onBackPressedDispatcher.addCallback(dlg, callback)

        val viewBinding = SourceWebLoginDialogView.create(
            activity = activity,
            displayName = policy.displayName,
            initialGuidanceHint = buildGuidanceHint(policy.sourceId),
            localized = ::localized,
            isDaylight = isDaylight,
            callbacks = SourceWebLoginDialogViewCallbacks(
                onBackClick = ::handleBackAction,
                onRefreshCheckClick = ::handleManualRefreshAndCheck,
                onExternalBrowserClick = ::openCurrentPageInExternalBrowser,
                onCloseClick = { finish(authenticated = false, cancelled = true) },
                onPasteLinkClick = ::handlePasteVerificationLinkClick,
                onOpenDetectedLinkClick = {
                    val detected = lastDetectedClipboardUrl
                    if (!detected.isNullOrBlank()) {
                        loadVerificationUrl(detected)
                    }
                },
                onEmailFallbackClick = {
                    destroyPopupWebView()
                    webView?.requestFocus()
                },
                onRetryPageClick = {
                    val active = popupWebView ?: webView
                    if (active != null) {
                        active.reload()
                    } else if (webContainer != null && !recreateMainWebView(policy.loginUrl)) {
                        finish(authenticated = false, cancelled = false)
                    }
                },
            ),
        )

        val wv = createConfiguredWebView(isPopup = false)
        viewBinding.webContainer.addView(
            wv,
            FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            ),
        )

        dlg.setContentView(viewBinding.root)
        dlg.window?.let { configureDialogWindowEdgeToEdge(it, isDaylight) }
        dlg.setOnCancelListener { finish(authenticated = false, cancelled = true) }
        dlg.setOnDismissListener {
            finish(authenticated = false, cancelled = true)
        }

        dialog = dlg
        this.viewBinding = viewBinding
        webContainer = viewBinding.webContainer
        webView = wv
        progressBar = viewBinding.progressBar
        backBtn = viewBinding.backBtn
        hintBanner = viewBinding.hintBanner
        hintTextView = viewBinding.hintTextView
        clipboardBanner = viewBinding.clipboardBanner
        clipboardBannerText = viewBinding.clipboardBannerText
        errorBanner = viewBinding.errorBanner
        errorBannerText = viewBinding.errorBannerText
        errorEmailFallbackBtn = viewBinding.errorEmailFallbackBtn
        setActiveDialog(this)
        syncBackInterceptionState()

        val startUrl = initialUrl?.takeIf { SourceWebLoginPolicy.isVerificationUrlForSource(policy.sourceId, it) }
            ?: policy.loginUrl
        dlg.show()
        ViewCompat.requestApplyInsets(viewBinding.root)
        if (clearExistingCookies) {
            scheduleInitialCookieClear(
                clearCookies = { SourceWebLoginPolicy.clearAuthSessionCookies(policy) },
                onReady = {
                    if (webView !== wv) return@scheduleInitialCookieClear
                    wv.loadUrl(startUrl, SourceWebLoginPolicy.buildLoginRequestHeaders())
                    startPolling()
                },
            )
        } else {
            wv.loadUrl(startUrl, SourceWebLoginPolicy.buildLoginRequestHeaders())
            startPolling()
        }
        inspectClipboardForVerificationLink()
    }

    internal fun scheduleInitialCookieClear(
        clearCookies: () -> Unit = { SourceWebLoginPolicy.clearAuthSessionCookies(policy) },
        onReady: () -> Unit,
    ): Boolean {
        val deliverReady = {
            dispatchToMain {
                if (isActiveForWork()) {
                    onReady()
                } else if (!isDestroyed) {
                    finish(authenticated = false, cancelled = true)
                }
            }
        }
        return submitIoTask(
            taskName = "clearAuthSessionCookies",
            onRejected = {
                if (isActiveForWork()) {
                    deliverReady()
                } else if (!isDestroyed) {
                    dispatchToMain {
                        if (!isDestroyed) {
                            finish(authenticated = false, cancelled = true)
                        }
                    }
                }
            },
        ) {
            clearCookies()
            if (isActiveForWork()) {
                deliverReady()
            }
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private fun createConfiguredWebView(isPopup: Boolean): WebView {
        val wv = WebView(activity)
        wv.isVerticalScrollBarEnabled = false
        wv.isHorizontalScrollBarEnabled = false
        wv.setBackgroundColor(
            SourceWebLoginPolicy.resolveMainWebViewBackgroundColorInt(
                sourceId = policy.sourceId,
                isDaylight = dialogPalette.isDaylight,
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

        // Prevent Android WebView from broadcasting the app package name in `X-Requested-With` to auth hosts.
        disableRequestedWithHeader(wv.settings)

        val cookieManager = CookieManager.getInstance()
        cookieManager.setAcceptCookie(true)
        cookieManager.setAcceptThirdPartyCookies(wv, true)

        wv.webChromeClient = object : WebChromeClient() {
            override fun onProgressChanged(view: WebView?, newProgress: Int) {
                progressBar?.progress = newProgress
                progressBar?.visibility = if (newProgress in 1..99) View.VISIBLE else View.GONE
            }

            override fun onCreateWindow(
                view: WebView?,
                isDialog: Boolean,
                isUserGesture: Boolean,
                resultMsg: Message?,
            ): Boolean {
                if (!isActiveForWork()) return false
                val transport = resultMsg?.obj as? WebView.WebViewTransport ?: return false
                Log.d(TAG, "[SourceWebViewLoginDialog] Opening OAuth popup window for ${policy.sourceId}")
                // Replace any stale popup before mounting the new OAuth child WebView.
                destroyPopupWebView()
                val child = createConfiguredWebView(isPopup = true)
                popupWebView = child
                webContainer?.addView(
                    child,
                    FrameLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT,
                        ViewGroup.LayoutParams.MATCH_PARENT,
                    ),
                )
                child.bringToFront()
                child.requestFocus()
                syncBackInterceptionState()
                transport.webView = child
                resultMsg.sendToTarget()
                return true
            }

            override fun onCloseWindow(window: WebView?) {
                Log.d(TAG, "[SourceWebViewLoginDialog] Closing OAuth popup window for ${policy.sourceId}")
                if (window === popupWebView || isPopup) {
                    destroyPopupWebView()
                    webView?.requestFocus()
                    checkCookiesAndMaybeFinish(webView?.url.orEmpty())
                }
            }
        }

        wv.webViewClient = object : WebViewClient() {
            override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                val targetUrl = request?.url?.toString().orEmpty()
                return when (val handling = SourceWebLoginPolicy.resolveWebViewNavigationHandling(targetUrl, policy)) {
                    is WebViewNavigationHandling.AllowAndCheckCookies -> {
                        checkCookiesAndMaybeFinish(handling.targetUrl)
                        false
                    }
                    is WebViewNavigationHandling.LoadFallbackUrl -> {
                        view?.loadUrl(handling.fallbackUrl)
                        true
                    }
                    is WebViewNavigationHandling.BlockScheme -> {
                        // Intercept intent:// or custom app schemes so WebView never flashes ERR_UNKNOWN_URL_SCHEME.
                        Log.d(TAG, "[SourceWebViewLoginDialog] Blocked non-web scheme=${handling.scheme} during ${policy.sourceId} login")
                        true
                    }
                }
            }

            override fun onPageStarted(view: WebView?, url: String?, favicon: Bitmap?) {
                super.onPageStarted(view, url, favicon)
                syncBackInterceptionState()
            }

            override fun doUpdateVisitedHistory(view: WebView?, url: String?, isReload: Boolean) {
                super.doUpdateVisitedHistory(view, url, isReload)
                syncBackInterceptionState()
                if (view == null) return
                val safeUrl = url.orEmpty()
                when (SourceWebLoginPolicy.resolveVisitedHistoryGoogleOAuthAction(safeUrl)) {
                    GoogleOAuthCheckAction.SHOW_BLOCKED_BANNER -> showGoogleWebViewBlockedBanner()
                    GoogleOAuthCheckAction.SCHEDULE_CHECK_ONLY -> scheduleGoogleWebViewBlockCheck(view, safeUrl)
                    GoogleOAuthCheckAction.PROBE_AND_SCHEDULE_CHECK -> {
                        probeGoogleWebViewBlock(view)
                        scheduleGoogleWebViewBlockCheck(view, safeUrl)
                    }
                    GoogleOAuthCheckAction.NONE -> Unit
                }
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                syncBackInterceptionState()
                val safeUrl = url.orEmpty()
                val decision = SourceWebLoginPolicy.resolvePageFinishedDecision(
                    url = safeUrl,
                    sourceId = policy.sourceId,
                    isPopup = isPopup,
                )
                if (decision.updateContextualGuidance) {
                    updateContextualGuidance(safeUrl)
                }
                if (view != null) {
                    if (decision.injectSoundCloudSigninFitScript) {
                        view.evaluateJavascript(SourceWebLoginPolicy.SOUNDCLOUD_SIGNIN_FIT_SCRIPT, null)
                    }
                    if (decision.scheduleSoundCloudUpsellWatchdog) {
                        scheduleSoundCloudUpsellWatchdog(view, safeUrl)
                    }
                    // Google serves disallowed_useragent / "This browser or app may not be secure" with HTTP 200
                    // (often rendered asynchronously by the accounts.google.com SPA in the user's locale).
                    when (decision.googleOAuthCheckAction) {
                        GoogleOAuthCheckAction.SHOW_BLOCKED_BANNER -> showGoogleWebViewBlockedBanner()
                        GoogleOAuthCheckAction.PROBE_AND_SCHEDULE_CHECK -> {
                            probeGoogleWebViewBlock(view)
                            scheduleGoogleWebViewBlockCheck(view, safeUrl)
                        }
                        GoogleOAuthCheckAction.SCHEDULE_CHECK_ONLY -> scheduleGoogleWebViewBlockCheck(view, safeUrl)
                        GoogleOAuthCheckAction.NONE -> Unit
                    }
                }
                checkCookiesAndMaybeFinish(safeUrl)
            }

            override fun onReceivedError(
                view: WebView?,
                request: WebResourceRequest?,
                error: WebResourceError?,
            ) {
                super.onReceivedError(view, request, error)
                val message = SourceWebLoginPolicy.resolveMainFrameErrorBannerMessage(
                    isForMainFrame = request?.isForMainFrame == true,
                    failingUrl = request?.url?.toString(),
                    description = error?.description?.toString(),
                    isZh = isZh,
                ) ?: return
                showInlineErrorBanner(message)
            }

            override fun onReceivedHttpError(
                view: WebView?,
                request: WebResourceRequest?,
                errorResponse: WebResourceResponse?,
            ) {
                super.onReceivedHttpError(view, request, errorResponse)
                if (
                    SourceWebLoginPolicy.shouldShowGoogleBlockedBannerOnHttpError(
                        isForMainFrame = request?.isForMainFrame == true,
                        statusCode = errorResponse?.statusCode,
                        failingUrl = request?.url?.toString(),
                    )
                ) {
                    showGoogleWebViewBlockedBanner()
                }
            }

            override fun onRenderProcessGone(view: WebView?, detail: RenderProcessGoneDetail?): Boolean {
                val target = when {
                    view === popupWebView -> RenderProcessGoneTarget.POPUP
                    view === webView -> RenderProcessGoneTarget.MAIN
                    else -> RenderProcessGoneTarget.STALE
                }
                val currentUrl = runCatching { view?.url }.getOrNull()
                val (didCrash, priorityAtExit) = extractRenderProcessGoneDetails(detail)
                return handleRenderProcessGone(
                    target = target,
                    currentUrl = currentUrl,
                    didCrash = didCrash,
                    priorityAtExit = priorityAtExit,
                )
            }
        }

        return wv
    }

    internal fun extractRenderProcessGoneDetails(detail: RenderProcessGoneDetail?): Pair<Boolean?, Int?> {
        if (!isAtLeastSdk(Build.VERSION_CODES.O, sdkIntProvider) || detail == null) {
            return null to null
        }
        return detail.didCrash() to detail.rendererPriorityAtExit()
    }

    @Suppress("DEPRECATION")
    internal fun applyDialogWindowEdgeToEdgePolicy(window: Window?) {
        val sdkInt = sdkIntProvider()
        if (EdgeToEdgeWindowPolicy.shouldSetLegacyTransparentSystemBarColors(sdkInt)) {
            val customSetter = legacySystemBarColorSetter
            if (customSetter != null) {
                customSetter(Color.TRANSPARENT, Color.TRANSPARENT)
            } else if (window != null) {
                window.statusBarColor = Color.TRANSPARENT
                window.navigationBarColor = Color.TRANSPARENT
            }
        }
        val cutoutMode = EdgeToEdgeWindowPolicy.resolveDisplayCutoutMode(sdkInt)
        if (cutoutMode != null && isAtLeastSdk(Build.VERSION_CODES.P, sdkIntProvider)) {
            val customCutoutSetter = displayCutoutModeSetter
            if (customCutoutSetter != null) {
                customCutoutSetter(cutoutMode)
            } else if (window != null) {
                window.attributes = window.attributes.apply {
                    layoutInDisplayCutoutMode = cutoutMode
                }
            }
        }
        if (
            isAtLeastSdk(Build.VERSION_CODES.Q, sdkIntProvider) &&
            EdgeToEdgeWindowPolicy.shouldDisableNavigationBarContrastEnforcement(sdkInt)
        ) {
            val customDisabler = contrastEnforcementDisabler
            if (customDisabler != null) {
                customDisabler()
            } else if (window != null) {
                window.isNavigationBarContrastEnforced = false
            }
        }
    }

    private fun configureDialogWindowEdgeToEdge(window: Window, isDaylight: Boolean) {
        WindowCompat.setDecorFitsSystemWindows(window, false)
        applyDialogWindowEdgeToEdgePolicy(window)
        window.setBackgroundDrawable(
            ColorDrawable(EdgeToEdgeWindowPolicy.resolveSurfaceBackgroundColorInt(isDaylight)),
        )
        WindowInsetsControllerCompat(window, window.decorView).apply {
            isAppearanceLightStatusBars = isDaylight
            isAppearanceLightNavigationBars = isDaylight
        }
    }

    /**
     * Handles WebView renderer termination for popup, main, and stale instances without allowing
     * the system to kill the shared host process (which also hosts MediaPlaybackService).
     */
    internal fun handleRenderProcessGone(
        target: RenderProcessGoneTarget,
        currentUrl: String?,
        didCrash: Boolean?,
        priorityAtExit: Int?,
        recreateAction: (String) -> Boolean = ::recreateMainWebView,
    ): Boolean {
        Log.w(
            TAG,
            "[SourceWebViewLoginDialog] Render process gone for source=${policy.sourceId} " +
                "target=$target didCrash=$didCrash priorityAtExit=$priorityAtExit",
        )
        val mainGoneCountAfterEvent = if (target == RenderProcessGoneTarget.MAIN && isActiveForWork()) {
            mainRenderProcessGoneCount += 1
            mainRenderProcessGoneCount
        } else {
            mainRenderProcessGoneCount
        }
        val outcome = SourceWebLoginPolicy.resolveRenderProcessGoneOutcome(
            target = target,
            settled = isDestroyed,
            hostAlive = isHostAlive(),
            mainGoneCountAfterEvent = mainGoneCountAfterEvent,
        )
        when (outcome) {
            RenderProcessGoneOutcome.DESTROY_POPUP_AND_NOTIFY -> {
                destroyPopupWebView()
                showInlineErrorBanner(
                    localized(
                        "第三方登录弹窗已异常关闭，请重试或改用邮箱密码 / 外部浏览器登录。",
                        "The OAuth popup closed unexpectedly. Please retry, use email/password, or open in your external browser.",
                    ),
                )
            }
            RenderProcessGoneOutcome.RECREATE_MAIN_WEBVIEW -> {
                val recoveryUrl = SourceWebLoginPolicy.resolveRenderProcessRecoveryUrl(currentUrl, policy)
                destroyPopupWebView()
                destroyWebView()
                if (recreateAction(recoveryUrl)) {
                    showInlineErrorBanner(
                        localized(
                            "登录页面渲染进程已异常退出并自动重启，可继续登录或切换外部浏览器。",
                            "The login page renderer exited unexpectedly and has been restarted. You can continue signing in or open in your external browser.",
                        ),
                    )
                } else {
                    finish(authenticated = false, cancelled = false)
                }
            }
            RenderProcessGoneOutcome.FINISH_FAILED -> {
                destroyPopupWebView()
                destroyWebView()
                finish(authenticated = false, cancelled = false)
            }
            RenderProcessGoneOutcome.CLEANUP_ONLY -> {
                destroyPopupWebView()
                if (target == RenderProcessGoneTarget.MAIN) {
                    destroyWebView()
                }
                if (!isDestroyed && !isHostAlive()) {
                    finish(authenticated = false, cancelled = true)
                }
            }
            RenderProcessGoneOutcome.IGNORE_STALE -> {
                // Stale or already detached WebView; keep active dialog state untouched.
            }
        }
        return true
    }

    private fun recreateMainWebView(targetUrl: String): Boolean {
        if (!isActiveForWork()) return false
        val container = webContainer ?: return false
        cancelSoundCloudUpsellWatchdog()
        destroyPopupWebView()
        destroyWebView()
        val replacement = try {
            createConfiguredWebView(isPopup = false)
        } catch (err: Throwable) {
            Log.e(
                TAG,
                "[SourceWebViewLoginDialog] Failed to recreate login WebView for source=${policy.sourceId}",
                err,
            )
            return false
        }
        webView = replacement
        container.addView(
            replacement,
            FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            ),
        )
        replacement.requestFocus()
        syncBackInterceptionState()
        replacement.loadUrl(targetUrl, SourceWebLoginPolicy.buildLoginRequestHeaders())
        startPolling()
        return true
    }

    private fun buildGuidanceHint(sourceId: String): String = when (sourceId.lowercase(Locale.US)) {
        "bandcamp" -> localized(
            "收到邮箱验证时，请复制验证链接点左侧「粘贴验证链接」在软件内打开，或把链接分享给 Folia。",
            "For email verification, copy the email link and tap Paste Verify Link (or share it to Folia).",
        )
        "soundcloud" -> localized(
            "仅兜底：Google / SoundCloud 可能将内置网页拦截为不安全浏览器；建议返回使用「系统浏览器 / Custom Tabs 授权登录」，或点右上角「浏览器」用真实浏览器打开。",
            "Fallback only: Google / SoundCloud may block embedded WebViews as insecure. Prefer returning to system browser / Custom Tabs OAuth, or tap Browser above.",
        )
        else -> localized(
            "登录成功后将自动保存凭证；如遇验证邮件可粘贴验证链接直接打开。",
            "Credentials save automatically once signed in; paste verification links if needed.",
        )
    }

    private fun buildVerificationStepGuidanceHint(): String = localized(
        "请复制邮件里的验证链接点「粘贴验证链接」打开，或在外部点完后点右上角「刷新检查」。",
        "Copy the email verification link and tap Paste Verify Link, or tap Check after verifying.",
    )

    private fun updateContextualGuidance(url: String) {
        val isVerificationStep = SourceWebLoginPolicy.isVerificationStepUrl(policy.sourceId, url)
        isVerificationStepHint = isVerificationStep
        if (isVerificationStep) {
            hintTextView?.text = buildVerificationStepGuidanceHint()
            hintTextView?.setTextColor(Color.parseColor(dialogPalette.hintHighlightTextHex))
        } else {
            hintTextView?.text = buildGuidanceHint(policy.sourceId)
            hintTextView?.setTextColor(Color.parseColor(dialogPalette.mutedTextHex))
        }
    }

    private fun showInlineErrorBanner(message: String, showEmailFallbackAction: Boolean = false) {
        if (!isActiveForWork()) return
        dispatchToMain {
            if (!isActiveForWork()) return@dispatchToMain
            lastErrorBannerMessage = message
            errorBannerText?.text = message
            errorEmailFallbackBtn?.visibility = if (showEmailFallbackAction && popupWebView != null) {
                View.VISIBLE
            } else {
                View.GONE
            }
            errorBanner?.visibility = View.VISIBLE
        }
    }

    private fun showGoogleWebViewBlockedBanner() {
        showInlineErrorBanner(
            message = localized(
                "Google 禁止在内置 WebView 中完成 Google 账号登录。请点下方「改用邮箱密码登录」（直接返回邮箱输入框），或用系统浏览器打开 SoundCloud 后复制 oauth_token。",
                "Google blocks signing in with Google inside embedded WebViews. Tap Use Email & Password below, or open SoundCloud in your system browser.",
            ),
            showEmailFallbackAction = true,
        )
    }

    private fun probeGoogleWebViewBlock(view: WebView) {
        if (!isActiveForWork()) return
        view.evaluateJavascript(
            "(function(){return ((document.body&&document.body.innerText)||'').slice(0,1200);})();",
        ) { raw ->
            if (!isActiveForWork()) return@evaluateJavascript
            if (SourceWebLoginPolicy.isGoogleWebViewBlockedText(raw)) {
                showGoogleWebViewBlockedBanner()
            }
        }
    }

    private fun scheduleGoogleWebViewBlockCheck(view: WebView, url: String) {
        cancelGoogleBlockCheck()
        if (!isActiveForWork()) return
        val task = Runnable {
            if (!isActiveForWork()) return@Runnable
            if (view !== popupWebView && view !== webView) return@Runnable
            if (SourceWebLoginPolicy.isGoogleOAuthBlockedUrl(view.url ?: url)) {
                showGoogleWebViewBlockedBanner()
                return@Runnable
            }
            probeGoogleWebViewBlock(view)
        }
        googleBlockCheckRunnable = task
        mainDelayedDispatcher(task, 650L)
    }

    private fun cancelGoogleBlockCheck() {
        googleBlockCheckRunnable?.let { mainCallbacksRemover(it) }
        googleBlockCheckRunnable = null
    }

    /** Called by MainActivity.onResume / dialog focus regain after returning from Mail or external browser. */
    fun onHostResumed() {
        if (isDestroyed) return
        if (!isHostAlive()) {
            dispatchToMain {
                if (!isDestroyed) {
                    finish(authenticated = false, cancelled = true)
                }
            }
            return
        }
        submitIoTask(
            taskName = "onHostResumedFlush",
            onRejected = {
                if (!isDestroyed && !isHostAlive()) {
                    dispatchToMain {
                        if (!isDestroyed) {
                            finish(authenticated = false, cancelled = true)
                        }
                    }
                }
            },
        ) {
            try {
                cookieFlusher()
            } catch (_: Exception) {
                // Best-effort cookie flush off the main thread.
            }
            if (isDestroyed) return@submitIoTask
            dispatchToMain {
                if (isDestroyed) return@dispatchToMain
                if (!isHostAlive()) {
                    finish(authenticated = false, cancelled = true)
                    return@dispatchToMain
                }
                val active = popupWebView ?: webView
                val currentUrl = active?.url ?: activeUrlProvider()
                checkCookiesAndMaybeFinish(
                    currentUrl = currentUrl,
                    onNoValidCookie = {
                        if (isDestroyed || persistingCookie) return@checkCookiesAndMaybeFinish

                        inspectClipboardForVerificationLink()

                        val currentActive = popupWebView ?: webView
                        if (currentActive == null) {
                            if (webContainer != null && !recreateMainWebView(policy.loginUrl)) {
                                finish(authenticated = false, cancelled = false)
                            }
                            return@checkCookiesAndMaybeFinish
                        }

                        val elapsedMs = if (lastPausedAtMs > 0L) System.currentTimeMillis() - lastPausedAtMs else 0L
                        if (SourceWebLoginPolicy.shouldReloadOnResume(policy.sourceId, currentActive.url.orEmpty(), elapsedMs)) {
                            currentActive.reload()
                        }
                    },
                )
            }
        }
    }

    /** Loads a validated verification URL directly inside the active WebView so cookies land inside Folia. */
    fun loadVerificationUrl(rawUrl: String): Boolean {
        if (!isActiveForWork()) return false
        val clean = rawUrl.trim()
        if (!SourceWebLoginPolicy.isVerificationUrlForSource(policy.sourceId, clean)) return false
        dispatchToMain {
            if (!isActiveForWork()) {
                if (!isDestroyed) {
                    finish(authenticated = false, cancelled = true)
                }
                return@dispatchToMain
            }
            errorBanner?.visibility = View.GONE
            clipboardBanner?.visibility = View.GONE
            destroyPopupWebView()
            val currentWebView = webView
            if (currentWebView != null) {
                currentWebView.loadUrl(clean, SourceWebLoginPolicy.buildLoginRequestHeaders())
            } else if (webContainer != null && !recreateMainWebView(clean)) {
                finish(authenticated = false, cancelled = false)
            }
        }
        return true
    }

    internal fun handleBackAction() {
        if (isDestroyed) return
        val popup = popupWebView
        val main = webView
        when (
            SourceWebLoginPolicy.resolveBackAction(
                hasPopupWebView = popup != null,
                popupCanGoBack = popup?.canGoBack() == true,
                mainCanGoBack = main?.canGoBack() == true,
            )
        ) {
            LoginBackAction.POPUP_GO_BACK -> {
                popup?.goBack()
                syncBackInterceptionState()
            }
            LoginBackAction.CLOSE_POPUP -> {
                destroyPopupWebView()
                webView?.requestFocus()
                checkCookiesAndMaybeFinish(webView?.url.orEmpty())
            }
            LoginBackAction.MAIN_GO_BACK -> {
                main?.goBack()
                syncBackInterceptionState()
            }
            LoginBackAction.DISMISS_DIALOG -> finish(authenticated = false, cancelled = true)
        }
    }

    internal fun handleManualRefreshAndCheck() {
        if (!isActiveForWork()) return
        errorBanner?.visibility = View.GONE
        val runPostFlushCheck = {
            dispatchToMain {
                if (isDestroyed) return@dispatchToMain
                if (!isHostAlive()) {
                    finish(authenticated = false, cancelled = true)
                    return@dispatchToMain
                }
                val active = popupWebView ?: webView
                val currentUrl = active?.url ?: activeUrlProvider()
                checkCookiesAndMaybeFinish(
                    currentUrl = currentUrl,
                    onNoValidCookie = {
                        if (!isDestroyed && !persistingCookie) {
                            val currentActive = popupWebView ?: webView
                            if (currentActive != null) {
                                currentActive.reload()
                            } else if (webContainer != null && !recreateMainWebView(policy.loginUrl)) {
                                finish(authenticated = false, cancelled = false)
                            }
                        }
                    },
                )
            }
        }
        submitIoTask(
            taskName = "manualRefreshFlush",
            onRejected = {
                if (isActiveForWork()) {
                    runPostFlushCheck()
                } else if (!isDestroyed) {
                    dispatchToMain {
                        if (!isDestroyed) {
                            finish(authenticated = false, cancelled = true)
                        }
                    }
                }
            },
        ) {
            try {
                cookieFlusher()
            } catch (_: Exception) {
                // Best-effort flush before checking cookies.
            }
            if (isDestroyed) return@submitIoTask
            runPostFlushCheck()
        }
    }

    private fun openCurrentPageInExternalBrowser() {
        val candidate = SourceWebLoginPolicy.resolveExternalBrowserUrl(popupWebView?.url ?: webView?.url, policy)
        val result = CustomTabsLauncher.openUrlDetailed(activity, candidate)
        if (!result.launched) {
            showInlineErrorBanner(
                localized(
                    "未检测到可用真实浏览器，已阻止跳转到官方 App。请安装/启用浏览器，或在系统应用设置中关闭 SoundCloud 的「打开受支持的链接」后重试，也可返回弹窗复制登录链接。",
                    "No usable real browser was found; bare launch was blocked to prevent app hijacking. Enable a browser or disable SoundCloud's \"Open supported links\" in system settings, or return to copy the login link.",
                ),
            )
        }
    }

    private fun inspectClipboardForVerificationLink() {
        val clipText = readClipboardText() ?: return
        val detected = SourceWebLoginPolicy.extractVerificationLink(clipText, preferredSourceId = policy.sourceId) ?: return
        if (detected.sourceId != policy.sourceId) return
        if (detected.url == lastOfferedClipboardUrl) return
        lastDetectedClipboardUrl = detected.url
        lastOfferedClipboardUrl = detected.url
        clipboardBannerText?.text = localized(
            "检测到 ${policy.displayName} 验证链接，点此在软件内打开完成登录",
            "${policy.displayName} verification link detected — tap to open in app",
        )
        clipboardBanner?.visibility = View.VISIBLE
    }

    private fun readClipboardText(): String? {
        return try {
            val cm = activity.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager ?: return null
            if (!cm.hasPrimaryClip()) return null
            val clip = cm.primaryClip ?: return null
            if (clip.itemCount <= 0) return null
            clip.getItemAt(0)?.coerceToText(activity)?.toString()?.trim()?.takeIf { it.isNotEmpty() }
        } catch (_: Exception) {
            null
        }
    }

    private fun handlePasteVerificationLinkClick() {
        val clipText = readClipboardText()
        val detected = SourceWebLoginPolicy.extractVerificationLink(clipText, preferredSourceId = policy.sourceId)
        if (detected != null && detected.sourceId == policy.sourceId) {
            loadVerificationUrl(detected.url)
            return
        }

        if (!isActiveForWork()) return
        dismissPasteLinkDialog()

        // Fallback modal input if clipboard is empty, Android restricted background read, or user wants to paste manually.
        val inputHorizontalPad = TypedValue.applyDimension(
            TypedValue.COMPLEX_UNIT_DIP,
            20f,
            activity.resources.displayMetrics,
        ).toInt()
        val inputTopPad = TypedValue.applyDimension(
            TypedValue.COMPLEX_UNIT_DIP,
            8f,
            activity.resources.displayMetrics,
        ).toInt()
        val alertThemeResId = SystemThemeStateTracker.resolveAlertDialogThemeResId(resolveDialogIsDaylight())
        val dialogContext = ContextThemeWrapper(activity, alertThemeResId)
        val input = EditText(dialogContext).apply {
            hint = "https://${if (policy.sourceId == "bandcamp") "bandcamp.com" else "soundcloud.com"}/..."
            setSingleLine(true)
            setText(clipText.orEmpty())
            layoutParams = FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            )
        }
        val inputContainer = FrameLayout(dialogContext).apply {
            setPadding(inputHorizontalPad, inputTopPad, inputHorizontalPad, 0)
            addView(input)
        }
        val alert = AlertDialog.Builder(dialogContext, alertThemeResId)
            .setTitle(localized("粘贴 ${policy.displayName} 验证链接", "Paste ${policy.displayName} Verification Link"))
            .setMessage(
                localized(
                    "粘贴邮件中的 ${policy.displayName} 登录验证链接，Folia 将在内置网页直接打开并自动完成登录。",
                    "Paste the ${policy.displayName} email verification URL to open it directly inside Folia.",
                ),
            )
            .setView(inputContainer)
            .setNegativeButton(localized("取消", "Cancel"), null)
            .setPositiveButton(localized("打开验证", "Open Link")) { _, _ ->
                val pasted = SourceWebLoginPolicy.extractVerificationLink(
                    input.text?.toString(),
                    preferredSourceId = policy.sourceId,
                )
                if (pasted != null && pasted.sourceId == policy.sourceId) {
                    loadVerificationUrl(pasted.url)
                } else {
                    showInlineErrorBanner(
                        localized(
                            "未识别到有效的 ${policy.displayName} HTTPS 验证链接，请确认完整复制邮件中的链接。",
                            "Could not recognize a valid ${policy.displayName} HTTPS verification URL.",
                        ),
                    )
                }
            }
            .create()
        alert.setOnDismissListener {
            if (pasteLinkDialog === alert) {
                pasteLinkDialog = null
            }
        }
        pasteLinkDialog = alert
        alert.show()
    }

    internal fun startPolling() {
        stopPolling()
        if (!isActiveForWork() || persistingCookie) return
        pollingActiveState.set(true)
        scheduleNextPoll(INITIAL_POLL_DELAY_MS)
    }

    private fun scheduleNextPoll(delayMs: Long) {
        if (!pollingActiveState.get() || !isActiveForWork() || persistingCookie) return
        pollRunnable?.let { mainCallbacksRemover(it) }
        val task = Runnable {
            if (isDestroyed || !pollingActiveState.get()) return@Runnable
            if (!isHostAlive()) {
                finish(authenticated = false, cancelled = true)
                return@Runnable
            }
            if (persistingCookie) return@Runnable
            checkCookiesAndMaybeFinish(
                currentUrl = activeUrlProvider(),
                reschedulePollingOnMiss = true,
            )
        }
        pollRunnable = task
        mainDelayedDispatcher(task, delayMs)
    }

    private fun scheduleSoundCloudUpsellWatchdog(view: WebView, loadedUrl: String) {
        cancelSoundCloudUpsellWatchdog()
        if (!isActiveForWork()) return
        val task = Runnable {
            if (!isActiveForWork() || view !== webView) return@Runnable
            view.evaluateJavascript(SourceWebLoginPolicy.SOUNDCLOUD_UPSELL_DETECT_SCRIPT) { raw ->
                if (!isActiveForWork() || view !== webView) return@evaluateJavascript
                val result = raw?.trim()?.trim('"').orEmpty()
                if (result == "upsell" || (SourceWebLoginPolicy.isSoundCloudMobileHost(loadedUrl) && result != "ready")) {
                    if (!soundCloudDesktopFallbackAttempted) {
                        soundCloudDesktopFallbackAttempted = true
                        Log.w(TAG, "[SourceWebViewLoginDialog] Detected SoundCloud mobile upsell/spinner; reloading desktop signin")
                        view.settings.userAgentString = SourceWebLoginPolicy.DESKTOP_LOGIN_USER_AGENT
                        view.loadUrl(policy.loginUrl, SourceWebLoginPolicy.buildLoginRequestHeaders())
                    } else {
                        showInlineErrorBanner(
                            localized(
                                "SoundCloud 登录页被移动端引导页拦截。请点下方「在外部浏览器打开」，或关闭弹窗后手动粘贴 Cookie / oauth_token。",
                                "SoundCloud showed a mobile app-upsell page instead of sign-in. Open in your external browser or paste your oauth_token manually.",
                            ),
                        )
                    }
                }
            }
        }
        soundCloudUpsellWatchdog = task
        mainDelayedDispatcher(task, 3000L)
    }

    private fun cancelSoundCloudUpsellWatchdog() {
        soundCloudUpsellWatchdog?.let { mainCallbacksRemover(it) }
        soundCloudUpsellWatchdog = null
    }

    internal fun stopPolling() {
        pollingActiveState.set(false)
        pollRunnable?.let { mainCallbacksRemover(it) }
        pollRunnable = null
        cancelSoundCloudUpsellWatchdog()
        cancelGoogleBlockCheck()
    }

    internal fun checkCookiesAndMaybeFinish(
        currentUrl: String,
        reschedulePollingOnMiss: Boolean = false,
        onNoValidCookie: (() -> Unit)? = null,
    ): Boolean {
        if (!isActiveForWork() || persistingCookie) return false
        if (!checkingCookiesState.compareAndSet(false, true)) {
            if (isActiveForWork() && !persistingCookie) {
                onNoValidCookie?.invoke()
                if (reschedulePollingOnMiss && pollingActiveState.get()) {
                    scheduleNextPoll(POLL_INTERVAL_MS)
                }
            }
            return false
        }
        val candidateUrls = buildList {
            add(policy.loginCookieDomain)
            addAll(policy.additionalCookieDomains)
            if (SourceWebLoginPolicy.isAllowedCookieCaptureUrl(currentUrl, policy)) add(currentUrl)
        }.distinct()

        return submitIoTask(
            taskName = "checkAuthCookies",
            onRejected = {
                checkingCookiesState.set(false)
                if (isDestroyed) return@submitIoTask
                if (!isHostAlive()) {
                    dispatchToMain {
                        if (!isDestroyed) {
                            finish(authenticated = false, cancelled = true)
                        }
                    }
                    return@submitIoTask
                }
                val canReschedule = reschedulePollingOnMiss && pollingActiveState.get() && !ioExecutor.isShutdown
                if (onNoValidCookie != null || canReschedule) {
                    dispatchToMain {
                        if (isDestroyed) return@dispatchToMain
                        if (!isHostAlive()) {
                            finish(authenticated = false, cancelled = true)
                            return@dispatchToMain
                        }
                        if (!persistingCookie) {
                            onNoValidCookie?.invoke()
                            if (reschedulePollingOnMiss && pollingActiveState.get() && isActiveForWork() && !ioExecutor.isShutdown) {
                                scheduleNextPoll(POLL_INTERVAL_MS)
                            }
                        }
                    }
                }
            },
        ) {
            var capturedCookie: String? = null
            try {
                for (candidate in candidateUrls) {
                    if (!isActiveForWork() || persistingCookie) {
                        return@submitIoTask
                    }
                    val rawCookie = try {
                        cookieReader(candidate)
                    } catch (_: Exception) {
                        null
                    }
                    if (
                        SourceWebLoginPolicy.isCapturedAuthCookieValid(rawCookie, policy.requiredCookieName) &&
                        !rawCookie.isNullOrBlank()
                    ) {
                        capturedCookie = rawCookie
                        break
                    }
                }
            } finally {
                checkingCookiesState.set(false)
            }

            if (capturedCookie != null) {
                if (!isActiveForWork() || persistingCookie) return@submitIoTask
                val validCookie = capturedCookie
                dispatchToMain {
                    if (isDestroyed) return@dispatchToMain
                    if (!isHostAlive()) {
                        finish(authenticated = false, cancelled = true)
                        return@dispatchToMain
                    }
                    if (!persistingCookie) {
                        persistCapturedCookie(validCookie, cookieFlusher)
                    }
                }
                return@submitIoTask
            }

            if (isDestroyed) return@submitIoTask
            if (!isHostAlive()) {
                dispatchToMain {
                    if (!isDestroyed) {
                        finish(authenticated = false, cancelled = true)
                    }
                }
                return@submitIoTask
            }
            if (onNoValidCookie != null || (reschedulePollingOnMiss && pollingActiveState.get())) {
                dispatchToMain {
                    if (isDestroyed) return@dispatchToMain
                    if (!isHostAlive()) {
                        finish(authenticated = false, cancelled = true)
                        return@dispatchToMain
                    }
                    if (!persistingCookie) {
                        onNoValidCookie?.invoke()
                        if (reschedulePollingOnMiss && pollingActiveState.get() && isActiveForWork() && !persistingCookie) {
                            scheduleNextPoll(POLL_INTERVAL_MS)
                        }
                    }
                }
            }
        }
    }

    internal fun persistCapturedCookie(
        rawCookie: String,
        flushCookies: () -> Unit = cookieFlusher,
    ) {
        if (!isActiveForWork()) return
        if (!persistGuard.tryBeginPersist()) return
        stopPolling()
        val handleFailure: (String?) -> Unit = { logReason ->
            if (logReason != null) {
                Log.w(
                    TAG,
                    "[SourceWebViewLoginDialog] Failed to persist cookie for ${policy.sourceId}: $logReason",
                )
            }
            val message = localized(
                "保存 ${policy.displayName} 登录凭证失败，请点「刷新检查」重试或关闭后重试。",
                "Failed to save ${policy.displayName} credentials securely. Tap Check to retry or close and try again.",
            )
            persistGuard.abortPersist()
            dispatchToMain {
                persistGuard.abortPersist()
                if (isActiveForWork()) {
                    showInlineErrorBanner(message)
                }
            }
        }
        submitIoTask(
            taskName = "persistCapturedCookie",
            onRejected = {
                persistGuard.abortPersist()
                if (isActiveForWork()) {
                    handleFailure(null)
                }
            },
        ) {
            try {
                try {
                    flushCookies()
                } catch (_: Exception) {
                    // Best-effort cookie flush off the main thread.
                }
                val writeOutcome = persistGuard.executeProtectedWrite(
                    isHostAlive = ::isHostAlive,
                    writeAction = { credentialCommitter(policy.sourceId, rawCookie) },
                    rollbackAction = { credentialRollbacker(policy.sourceId) },
                )
                if (writeOutcome != SourceWebLoginPersistGuard.WriteOutcome.WRITTEN_PENDING_SETTLE) {
                    if (!isDestroyed && !isHostAlive()) {
                        dispatchToMain {
                            if (!isDestroyed) {
                                finish(authenticated = false, cancelled = true)
                            }
                        }
                    }
                    return@submitIoTask
                }
                dispatchToMain {
                    if (isActiveForWork()) {
                        finish(authenticated = true, cancelled = false)
                    } else if (!isDestroyed) {
                        finish(authenticated = false, cancelled = true)
                    }
                }
            } catch (err: Exception) {
                handleFailure(err.javaClass.simpleName)
            }
        }
    }

    private fun rollbackPersistedCookieAsync() {
        val rollback = Runnable {
            runCatching { credentialRollbacker(policy.sourceId) }
        }
        if (!ioExecutor.isShutdown) {
            try {
                ioExecutor.execute(rollback)
                return
            } catch (_: RejectedExecutionException) {
                // Fall back to inline cleanup so cancelled credentials never remain persisted.
            }
        }
        rollback.run()
    }

    private fun finish(authenticated: Boolean, cancelled: Boolean) {
        if (authenticated) {
            if (!persistGuard.trySettleAuthenticated()) return
        } else {
            val decision = persistGuard.trySettleTerminated()
            if (!decision.settledNow) return
            if (decision.needsCookieRollback) {
                rollbackPersistedCookieAsync()
            }
        }
        pollingActiveState.set(false)
        checkingCookiesState.set(false)
        detachHostLifecycleObserver()
        clearActiveDialogIfSame(this)
        stopPolling()
        mainAllCallbacksRemover()
        dismissPasteLinkDialog()
        destroyPopupWebView()
        destroyWebView()
        viewBinding = null
        lastConfigState = null
        isVerificationStepHint = false
        webContainer = null
        progressBar = null
        backBtn = null
        hintBanner = null
        hintTextView = null
        clipboardBanner = null
        clipboardBannerText = null
        errorBanner = null
        errorBannerText = null
        errorEmailFallbackBtn = null
        backPressedCallback = null
        val currentDialog = dialog
        dialog = null
        try {
            currentDialog?.dismiss()
        } catch (_: Exception) {
            // Dialog already dismissed.
        }
        onFinished(authenticated, cancelled)
    }

    private fun destroyPopupWebView() {
        cancelGoogleBlockCheck()
        val popup = popupWebView ?: return
        popupWebView = null
        try {
            popup.stopLoading()
            popup.webViewClient = WebViewClient()
            popup.webChromeClient = null
            (popup.parent as? ViewGroup)?.removeView(popup)
            popup.destroy()
        } catch (_: Exception) {
            // Ignore popup teardown errors.
        }
        if (!isDestroyed) {
            syncBackInterceptionState()
        }
    }

    private fun destroyWebView() {
        val wv = webView ?: return
        webView = null
        try {
            wv.stopLoading()
            wv.webViewClient = WebViewClient()
            wv.webChromeClient = null
            (wv.parent as? ViewGroup)?.removeView(wv)
            wv.destroy()
        } catch (_: Exception) {
            // Ignore teardown errors.
        }
    }

    companion object {
        private const val TAG = "FoliaSourceLogin"

        internal const val INITIAL_POLL_DELAY_MS = 800L
        internal const val POLL_INTERVAL_MS = 650L

        const val MAX_MAIN_RENDERER_RECOVERY_ATTEMPTS = SourceWebLoginPolicy.MAX_MAIN_RENDERER_RECOVERY_ATTEMPTS

        const val DESKTOP_LOGIN_USER_AGENT = SourceWebLoginPolicy.DESKTOP_LOGIN_USER_AGENT

        private fun createBoundedLoginIoExecutor(): ThreadPoolExecutor {
            val threadIndex = AtomicInteger(1)
            return ThreadPoolExecutor(
                1,
                2,
                30L,
                TimeUnit.SECONDS,
                LinkedBlockingQueue(16),
                ThreadFactory { runnable ->
                    Thread(runnable, "folia-source-login-io-${threadIndex.getAndIncrement()}").apply {
                        isDaemon = true
                    }
                },
                ThreadPoolExecutor.AbortPolicy(),
            ).apply {
                allowCoreThreadTimeOut(true)
            }
        }

        private val DEFAULT_IO_EXECUTOR: ExecutorService = createBoundedLoginIoExecutor()

        // Hold a weak reference to avoid leaking the host Activity via companion object storage.
        @Volatile
        private var activeDialogRef: WeakReference<SourceWebViewLoginDialog>? = null

        val activeDialog: SourceWebViewLoginDialog?
            get() = activeDialogRef?.get()

        private fun setActiveDialog(dialog: SourceWebViewLoginDialog?) {
            activeDialogRef = dialog?.let { WeakReference(it) }
        }

        private fun clearActiveDialogIfSame(dialog: SourceWebViewLoginDialog) {
            if (activeDialogRef?.get() === dialog) {
                activeDialogRef = null
            }
        }

        // AndroidX WebKit restricts REQUESTED_WITH_HEADER_ALLOW_LIST to library-group visibility,
        // but it is the supported runtime-checked API for clearing the X-Requested-With header on auth WebViews.
        @SuppressLint("RestrictedApi")
        private fun disableRequestedWithHeader(settings: WebSettings) {
            try {
                if (WebViewFeature.isFeatureSupported(WebViewFeature.REQUESTED_WITH_HEADER_ALLOW_LIST)) {
                    WebSettingsCompat.setRequestedWithHeaderOriginAllowList(settings, emptySet())
                }
            } catch (_: Throwable) {
                // Best-effort hardening when AndroidX WebKit feature is unavailable on older WebView builds.
            }
        }

        /** Dismisses [activeDialog] when its host [Activity] is being destroyed (or is no longer alive). */
        fun dismissForHost(host: Activity?) {
            val current = activeDialog ?: return
            if ((host != null && current.isAttachedTo(host)) || (host == null && !current.isHostAlive())) {
                current.dismiss()
            }
        }

        /** Dismisses any currently active login dialog cleanly. */
        fun dismissActive() {
            activeDialog?.dismiss()
        }

        fun computeDialogInsetPadding(
            systemBarsAndCutoutLeft: Int,
            systemBarsAndCutoutTop: Int,
            systemBarsAndCutoutRight: Int,
            systemBarsAndCutoutBottom: Int,
            imeBottom: Int,
            baseToolbarHorizontalPx: Int,
            baseToolbarVerticalPx: Int,
        ): DialogInsetPadding = SourceWebLoginPolicy.computeDialogInsetPadding(
            systemBarsAndCutoutLeft = systemBarsAndCutoutLeft,
            systemBarsAndCutoutTop = systemBarsAndCutoutTop,
            systemBarsAndCutoutRight = systemBarsAndCutoutRight,
            systemBarsAndCutoutBottom = systemBarsAndCutoutBottom,
            imeBottom = imeBottom,
            baseToolbarHorizontalPx = baseToolbarHorizontalPx,
            baseToolbarVerticalPx = baseToolbarVerticalPx,
        )

        fun resolveBackAction(
            hasPopupWebView: Boolean,
            popupCanGoBack: Boolean,
            mainCanGoBack: Boolean,
        ): LoginBackAction = SourceWebLoginPolicy.resolveBackAction(
            hasPopupWebView = hasPopupWebView,
            popupCanGoBack = popupCanGoBack,
            mainCanGoBack = mainCanGoBack,
        )

        fun shouldInterceptBackGesture(
            hasPopupWebView: Boolean,
            popupCanGoBack: Boolean,
            mainCanGoBack: Boolean,
        ): Boolean = SourceWebLoginPolicy.shouldInterceptBackGesture(
            hasPopupWebView = hasPopupWebView,
            popupCanGoBack = popupCanGoBack,
            mainCanGoBack = mainCanGoBack,
        )

        fun resolveRenderProcessGoneOutcome(
            target: RenderProcessGoneTarget,
            settled: Boolean,
            hostAlive: Boolean,
            mainGoneCountAfterEvent: Int,
            maxMainRecoveryAttempts: Int = MAX_MAIN_RENDERER_RECOVERY_ATTEMPTS,
        ): RenderProcessGoneOutcome = SourceWebLoginPolicy.resolveRenderProcessGoneOutcome(
            target = target,
            settled = settled,
            hostAlive = hostAlive,
            mainGoneCountAfterEvent = mainGoneCountAfterEvent,
            maxMainRecoveryAttempts = maxMainRecoveryAttempts,
        )

        fun resolveRenderProcessRecoveryUrl(
            currentUrl: String?,
            policy: SourceProxyPolicy,
        ): String = SourceWebLoginPolicy.resolveRenderProcessRecoveryUrl(currentUrl, policy)

        fun buildLoginRequestHeaders(locale: Locale = Locale.getDefault()): Map<String, String> =
            SourceWebLoginPolicy.buildLoginRequestHeaders(locale)

        fun isGoogleOAuthBlockedUrl(rawUrl: String?): Boolean =
            SourceWebLoginPolicy.isGoogleOAuthBlockedUrl(rawUrl)

        fun isGoogleWebViewBlockedText(rawText: String?): Boolean =
            SourceWebLoginPolicy.isGoogleWebViewBlockedText(rawText)

        fun resolveExternalBrowserUrl(currentUrl: String?, policy: SourceProxyPolicy): String =
            SourceWebLoginPolicy.resolveExternalBrowserUrl(currentUrl, policy)

        fun isAllowedCookieCaptureUrl(rawUrl: String?, policy: SourceProxyPolicy): Boolean =
            SourceWebLoginPolicy.isAllowedCookieCaptureUrl(rawUrl, policy)

        fun isHttpCookieCheckUrl(rawUrl: String?): Boolean =
            SourceWebLoginPolicy.isHttpCookieCheckUrl(rawUrl)

        fun resolveLoginUserAgent(sourceId: String, rawUa: String?): String =
            SourceWebLoginPolicy.resolveLoginUserAgent(sourceId, rawUa)

        internal fun isSoundCloudDesktopSigninUrl(rawUrl: String?): Boolean =
            SourceWebLoginPolicy.isSoundCloudDesktopSigninUrl(rawUrl)

        internal fun isSoundCloudMobileHost(rawUrl: String?): Boolean =
            SourceWebLoginPolicy.isSoundCloudMobileHost(rawUrl)

        fun sanitizeLoginUserAgent(rawUa: String?): String =
            SourceWebLoginPolicy.sanitizeLoginUserAgent(rawUa)

        fun isAllowedOAuthHost(rawHost: String?): Boolean =
            SourceWebLoginPolicy.isAllowedOAuthHost(rawHost)

        fun isGoogleOAuthUrl(rawUrl: String?): Boolean =
            SourceWebLoginPolicy.isGoogleOAuthUrl(rawUrl)

        fun classifyLoginNavigationUrl(rawUrl: String?, policy: SourceProxyPolicy): LoginNavigationDecision =
            SourceWebLoginPolicy.classifyLoginNavigationUrl(rawUrl, policy)

        internal fun extractIntentBrowserFallbackUrl(intentUrl: String): String? =
            SourceWebLoginPolicy.extractIntentBrowserFallbackUrl(intentUrl)

        fun isVerificationUrlForSource(
            sourceId: String,
            rawUrl: String?,
            registry: SourceProxyRegistry = SourceProxyRegistry(),
        ): Boolean = SourceWebLoginPolicy.isVerificationUrlForSource(sourceId, rawUrl, registry)

        fun extractVerificationLink(
            rawText: String?,
            preferredSourceId: String? = null,
            registry: SourceProxyRegistry = SourceProxyRegistry(),
        ): DetectedVerificationLink? = SourceWebLoginPolicy.extractVerificationLink(rawText, preferredSourceId, registry)

        fun isVerificationStepUrl(sourceId: String, rawUrl: String?): Boolean =
            SourceWebLoginPolicy.isVerificationStepUrl(sourceId, rawUrl)

        fun shouldReloadOnResume(sourceId: String, currentUrl: String?, elapsedBackgroundMs: Long): Boolean =
            SourceWebLoginPolicy.shouldReloadOnResume(sourceId, currentUrl, elapsedBackgroundMs)

        fun isCapturedAuthCookieValid(rawCookie: String?, requiredCookieName: String): Boolean =
            SourceWebLoginPolicy.isCapturedAuthCookieValid(rawCookie, requiredCookieName)

        fun clearAuthSessionCookies(policy: SourceProxyPolicy) =
            SourceWebLoginPolicy.clearAuthSessionCookies(policy)

        fun clearPolicyCookies(policy: SourceProxyPolicy) =
            SourceWebLoginPolicy.clearPolicyCookies(policy)

        fun clearDomainCookies(domainUrl: String) =
            SourceWebLoginPolicy.clearDomainCookies(domainUrl)
    }
}
