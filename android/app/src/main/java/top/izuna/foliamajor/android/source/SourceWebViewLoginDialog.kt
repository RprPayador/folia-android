package top.izuna.foliamajor.android.source

// 原生全屏 WebView 音源登录弹窗控制器，负责宿主生命周期、窗口安全区与协作者编排。
import android.annotation.SuppressLint
import android.app.Activity
import android.content.res.Configuration
import android.graphics.Color
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.Message
import android.util.Log
import android.view.View
import android.view.ViewGroup
import android.view.Window
import android.webkit.CookieManager
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebView
import android.widget.FrameLayout
import androidx.activity.ComponentDialog
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AlertDialog
import androidx.core.graphics.drawable.toDrawable
import androidx.core.graphics.toColorInt
import androidx.core.os.ConfigurationCompat
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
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
import java.util.concurrent.atomic.AtomicInteger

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
    internal var warningLogger: (String, Throwable?) -> Unit = { message, _ -> Log.w(TAG, message) }

    private val clipboardHelper = SourceWebLoginClipboardHelper(
        sourceId = policy.sourceId,
        clipboardTextProvider = SourceWebLoginClipboardHelper.createSystemClipboardTextProvider(activity),
        warningLogger = { message, err -> warningLogger(message, err) },
    )

    private val cookieCoordinator = SourceWebLoginCookieCoordinator(
        policy = policy,
        host = createCookieHost(),
    )

    private val webViewFactory = SourceWebLoginWebViewFactory(
        policy = policy,
        callbacks = createWebViewCallbacks(),
        warningLogger = { message, err -> warningLogger(message, err) },
    )

    internal val isDestroyed: Boolean
        get() = cookieCoordinator.isDestroyed

    internal val persistingCookie: Boolean
        get() = cookieCoordinator.persistingCookie

    internal val isCheckingCookies: Boolean
        get() = cookieCoordinator.isCheckingCookies

    internal val isPollingActive: Boolean
        get() = cookieCoordinator.isPollingActive

    private var dialog: ComponentDialog? = null
    private var backPressedCallback: OnBackPressedCallback? = null
    private var dialogPalette: SourceWebLoginDialogPalette = SourceWebLoginDialogPalette.DARK
    private var viewBinding: SourceWebLoginDialogViewBinding? = null
    private var lastConfigState: LoginDialogConfigState? = null
    private var currentLocale: Locale = Locale.getDefault()
    private var isVerificationStepHint: Boolean = false
    private var pasteLinkDialog: AlertDialog? = null
    private var hostLifecycleObserver: DefaultLifecycleObserver? = null
    private var webView: WebView? = null
    private var popupWebView: WebView? = null

    private var mainRenderProcessGoneCount = 0
    private var soundCloudUpsellWatchdog: Runnable? = null
    private var googleBlockCheckRunnable: Runnable? = null
    private var soundCloudDesktopFallbackAttempted = false
    private var lastPausedAtMs: Long = 0L

    val sourceId: String
        get() = policy.sourceId

    fun isAttachedTo(host: Activity): Boolean = activity === host

    fun isHostAlive(): Boolean = !activity.isFinishing && !activity.isDestroyed

    internal fun isActiveForWork(): Boolean = !isDestroyed && isHostAlive()

    private fun dispatchToMain(action: () -> Unit) {
        mainDispatcher(Runnable { action() })
    }

    private fun logStageWarning(stage: String, err: Throwable) {
        warningLogger(
            "[SourceWebViewLoginDialog] $stage failed for source=${policy.sourceId}: ${err.javaClass.simpleName}",
            err,
        )
    }

    private fun createCookieHost(): SourceWebLoginCookieHost = object : SourceWebLoginCookieHost {
        override fun isHostAlive(): Boolean = this@SourceWebViewLoginDialog.isHostAlive()
        override fun isExecutorShutdown(): Boolean = ioExecutor.isShutdown
        override fun dispatchToMain(action: () -> Unit) = this@SourceWebViewLoginDialog.dispatchToMain(action)
        override fun postDelayedMain(runnable: Runnable, delayMs: Long) = mainDelayedDispatcher(runnable, delayMs)
        override fun removeMainCallbacks(runnable: Runnable) = mainCallbacksRemover(runnable)
        override fun submitIoTask(taskName: String, onRejected: (() -> Unit)?, task: () -> Unit): Boolean =
            this@SourceWebViewLoginDialog.submitIoTask(taskName, onRejected, task)
        override fun executeIoRaw(task: Runnable) = ioExecutor.execute(task)
        override fun readCookie(url: String): String? = cookieReader(url)
        override fun flushCookies() = cookieFlusher()
        override fun activeUrl(): String = activeUrlProvider()
        override fun commitCredential(sourceId: String, rawCookie: String) = credentialCommitter(sourceId, rawCookie)
        override fun rollbackCredential(sourceId: String) = credentialRollbacker(sourceId)
        override fun localized(zh: String, en: String): String = this@SourceWebViewLoginDialog.localized(zh, en)
        override fun onShowInlineErrorBanner(message: String) = showInlineErrorBanner(message)
        override fun onFinish(authenticated: Boolean, cancelled: Boolean) = finish(authenticated, cancelled)
        override fun onStopAuxWatchdogs() {
            cancelSoundCloudUpsellWatchdog()
            cancelGoogleBlockCheck()
        }
        override fun logWarning(message: String, throwable: Throwable?) = warningLogger(message, throwable)
    }

    private fun createWebViewCallbacks(): SourceWebLoginWebViewCallbacks = object : SourceWebLoginWebViewCallbacks {
        override fun isActiveForWork(): Boolean = this@SourceWebViewLoginDialog.isActiveForWork()
        override fun isZh(): Boolean = this@SourceWebViewLoginDialog.isZh
        override fun onProgressChanged(newProgress: Int) {
            val progressBar = viewBinding?.progressBar ?: return
            progressBar.progress = newProgress
            progressBar.visibility = if (newProgress in 1..99) View.VISIBLE else View.GONE
        }
        override fun onOpenOAuthPopupWindow(resultMsg: Message?): Boolean = openOAuthPopupWindow(resultMsg)
        override fun onCloseOAuthPopupWindow(window: WebView?, isPopup: Boolean) = closeOAuthPopupWindow(window, isPopup)
        override fun onSyncBackInterceptionState() {
            syncBackInterceptionState()
        }
        override fun onCheckCookies(targetUrl: String) {
            checkCookiesAndMaybeFinish(targetUrl)
        }
        override fun onUpdateContextualGuidance(url: String) = updateContextualGuidance(url)
        override fun onShowInlineErrorBanner(message: String) = showInlineErrorBanner(message)
        override fun onShowGoogleBlockedBanner() = showGoogleWebViewBlockedBanner()
        override fun onProbeGoogleWebViewBlock(view: WebView) = probeGoogleWebViewBlock(view)
        override fun onScheduleGoogleWebViewBlockCheck(view: WebView, url: String) = scheduleGoogleWebViewBlockCheck(view, url)
        override fun onScheduleSoundCloudUpsellWatchdog(view: WebView, url: String) = scheduleSoundCloudUpsellWatchdog(view, url)
        override fun onInjectSoundCloudSigninFitScript(view: WebView) {
            view.evaluateJavascript(SourceWebLoginPolicy.SOUNDCLOUD_SIGNIN_FIT_SCRIPT, null)
        }
        override fun onLoadFallbackUrl(view: WebView?, fallbackUrl: String) {
            view?.loadUrl(fallbackUrl)
        }
        override fun onClassifyRenderProcessTarget(view: WebView?): RenderProcessGoneTarget = when {
            view === popupWebView -> RenderProcessGoneTarget.POPUP
            view === webView -> RenderProcessGoneTarget.MAIN
            else -> RenderProcessGoneTarget.STALE
        }
        override fun onExtractRenderProcessGoneDetails(detail: RenderProcessGoneDetail?): Pair<Boolean?, Int?> =
            extractRenderProcessGoneDetails(detail)
        override fun onRenderProcessGone(
            target: RenderProcessGoneTarget,
            currentUrl: String?,
            didCrash: Boolean?,
            priorityAtExit: Int?,
        ): Boolean = handleRenderProcessGone(target, currentUrl, didCrash, priorityAtExit)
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
            warningLogger(
                "[SourceWebViewLoginDialog] Rejected IO task=$taskName for source=${policy.sourceId}: ${err.javaClass.simpleName}",
                err,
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

    internal fun dismissPasteLinkDialog() {
        val alert = pasteLinkDialog ?: return
        pasteLinkDialog = null
        runCatching { alert.dismiss() }
            .onFailure { err -> logStageWarning("dismissPasteLinkDialog", err) }
    }

    private val isZh: Boolean
        get() = SourceWebLoginPolicy.isChineseLocale(currentLocale)

    private fun localized(zh: String, en: String): String = if (isZh) zh else en

    internal fun resolveLocaleFromConfig(newConfig: Configuration? = null): Locale {
        val fromNew = newConfig?.let {
            runCatching { ConfigurationCompat.getLocales(it)[0] }
                .onFailure { err -> logStageWarning("resolveLocaleFromConfig.newConfig", err) }
                .getOrNull()
        }
        if (fromNew != null) return fromNew
        val fromActivity = activity.resources?.configuration?.let {
            runCatching { ConfigurationCompat.getLocales(it)[0] }
                .onFailure { err -> logStageWarning("resolveLocaleFromConfig.activityConfig", err) }
                .getOrNull()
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

        applyConfigRefreshToUi(binding, activeDialogWindow, effectiveIsDaylight, decision.nextState)
    }

    private fun applyConfigRefreshToUi(
        binding: SourceWebLoginDialogViewBinding?,
        activeDialogWindow: Window?,
        effectiveIsDaylight: Boolean,
        nextState: LoginDialogConfigState,
    ) {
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
            binding.clipboardBannerText.text = if (clipboardHelper.lastDetectedUrl != null) {
                localized(
                    "检测到 ${policy.displayName} 验证链接，点此在软件内打开完成登录",
                    "${policy.displayName} verification link detected — tap to open in app",
                )
            } else {
                localized(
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
        webView?.setBackgroundColor(nextState.mainWebViewBackgroundColorInt)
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

        val dlg = createHostComponentDialog()
        val binding = createDialogViewBinding(isDaylight)
        val wv = webViewFactory.createConfiguredWebView(activity, isDaylight = dialogPalette.isDaylight, isPopup = false)
        binding.webContainer.addView(
            wv,
            FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            ),
        )
        dlg.setContentView(binding.root)
        dlg.window?.let { configureDialogWindowEdgeToEdge(it, isDaylight) }
        dlg.setOnCancelListener { finish(authenticated = false, cancelled = true) }
        dlg.setOnDismissListener { finish(authenticated = false, cancelled = true) }

        dialog = dlg
        viewBinding = binding
        webView = wv
        setActiveDialog(this)
        syncBackInterceptionState()

        val startUrl = initialUrl?.takeIf { SourceWebLoginPolicy.isVerificationUrlForSource(policy.sourceId, it) }
            ?: policy.loginUrl
        dlg.show()
        ViewCompat.requestApplyInsets(binding.root)
        startInitialWebLoad(wv, startUrl)
        inspectClipboardForVerificationLink()
    }

    private fun createHostComponentDialog(): ComponentDialog {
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
        return dlg
    }

    private fun createDialogViewBinding(isDaylight: Boolean): SourceWebLoginDialogViewBinding =
        SourceWebLoginDialogView.create(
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
                    val detected = clipboardHelper.lastDetectedUrl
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
                    } else if (viewBinding?.webContainer != null && !recreateMainWebView(policy.loginUrl)) {
                        finish(authenticated = false, cancelled = false)
                    }
                },
            ),
        )

    private fun startInitialWebLoad(wv: WebView, startUrl: String) {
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
    }

    private fun openOAuthPopupWindow(resultMsg: Message?): Boolean {
        if (!isActiveForWork()) return false
        val transport = resultMsg?.obj as? WebView.WebViewTransport ?: return false
        Log.d(TAG, "[SourceWebViewLoginDialog] Opening OAuth popup window for ${policy.sourceId}")
        // Replace any stale popup before mounting the new OAuth child WebView.
        destroyPopupWebView()
        val child = webViewFactory.createConfiguredWebView(activity, isDaylight = dialogPalette.isDaylight, isPopup = true)
        popupWebView = child
        viewBinding?.webContainer?.addView(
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

    private fun closeOAuthPopupWindow(window: WebView?, isPopup: Boolean) {
        Log.d(TAG, "[SourceWebViewLoginDialog] Closing OAuth popup window for ${policy.sourceId}")
        if (window === popupWebView || isPopup) {
            destroyPopupWebView()
            webView?.requestFocus()
            checkCookiesAndMaybeFinish(webView?.url.orEmpty())
        }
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
            EdgeToEdgeWindowPolicy.resolveSurfaceBackgroundColorInt(isDaylight).toDrawable(),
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
        warningLogger(
            "[SourceWebViewLoginDialog] Render process gone for source=${policy.sourceId} " +
                "target=$target didCrash=$didCrash priorityAtExit=$priorityAtExit",
            null,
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
            RenderProcessGoneOutcome.IGNORE_STALE -> Unit
        }
        return true
    }

    private fun recreateMainWebView(targetUrl: String): Boolean {
        if (!isActiveForWork()) return false
        val container = viewBinding?.webContainer ?: return false
        cancelSoundCloudUpsellWatchdog()
        destroyPopupWebView()
        destroyWebView()
        val replacement = runCatching {
            webViewFactory.createConfiguredWebView(activity, isDaylight = dialogPalette.isDaylight, isPopup = false)
        }.onFailure { err ->
            Log.e(
                TAG,
                "[SourceWebViewLoginDialog] Failed to recreate login WebView for source=${policy.sourceId}",
                err,
            )
            logStageWarning("recreateMainWebView", err)
        }.getOrNull() ?: return false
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
            "Fallback only: Google / SoundCloud may block embedded WebViews as insecure. " +
                "Prefer returning to system browser / Custom Tabs OAuth, or tap Browser above.",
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
        val hintTextView = viewBinding?.hintTextView ?: return
        if (isVerificationStep) {
            hintTextView.text = buildVerificationStepGuidanceHint()
            hintTextView.setTextColor(dialogPalette.hintHighlightTextHex.toColorInt())
        } else {
            hintTextView.text = buildGuidanceHint(policy.sourceId)
            hintTextView.setTextColor(dialogPalette.mutedTextHex.toColorInt())
        }
    }

    private fun showInlineErrorBanner(message: String, showEmailFallbackAction: Boolean = false) {
        if (!isActiveForWork()) return
        dispatchToMain {
            if (!isActiveForWork()) return@dispatchToMain
            lastErrorBannerMessage = message
            val binding = viewBinding ?: return@dispatchToMain
            binding.errorBannerText.text = message
            binding.errorEmailFallbackBtn.visibility = if (showEmailFallbackAction && popupWebView != null) {
                View.VISIBLE
            } else {
                View.GONE
            }
            binding.errorBanner.visibility = View.VISIBLE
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
            dispatchFinishIfNotDestroyed()
            return
        }
        submitIoTask(
            taskName = "onHostResumedFlush",
            onRejected = {
                if (!isDestroyed && !isHostAlive()) {
                    dispatchFinishIfNotDestroyed()
                }
            },
        ) {
            runCatching { cookieFlusher() }
                .onFailure { err -> logStageWarning("onHostResumed.cookieFlush", err) }
            if (isDestroyed) return@submitIoTask
            dispatchToMain { handleHostResumedOnMain() }
        }
    }

    private fun handleHostResumedOnMain() {
        if (isDestroyed) return
        if (!isHostAlive()) {
            finish(authenticated = false, cancelled = true)
            return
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
                    if (viewBinding?.webContainer != null && !recreateMainWebView(policy.loginUrl)) {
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
            viewBinding?.errorBanner?.visibility = View.GONE
            viewBinding?.clipboardBanner?.visibility = View.GONE
            destroyPopupWebView()
            val currentWebView = webView
            if (currentWebView != null) {
                currentWebView.loadUrl(clean, SourceWebLoginPolicy.buildLoginRequestHeaders())
            } else if (viewBinding?.webContainer != null && !recreateMainWebView(clean)) {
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
        viewBinding?.errorBanner?.visibility = View.GONE
        val runPostFlushCheck = {
            dispatchToMain { handleManualRefreshOnMain() }
        }
        submitIoTask(
            taskName = "manualRefreshFlush",
            onRejected = {
                if (isActiveForWork()) {
                    runPostFlushCheck()
                } else if (!isDestroyed) {
                    dispatchFinishIfNotDestroyed()
                }
            },
        ) {
            runCatching { cookieFlusher() }
                .onFailure { err -> logStageWarning("manualRefresh.cookieFlush", err) }
            if (isDestroyed) return@submitIoTask
            runPostFlushCheck()
        }
    }

    private fun handleManualRefreshOnMain() {
        if (isDestroyed) return
        if (!isHostAlive()) {
            finish(authenticated = false, cancelled = true)
            return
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
                    } else if (viewBinding?.webContainer != null && !recreateMainWebView(policy.loginUrl)) {
                        finish(authenticated = false, cancelled = false)
                    }
                }
            },
        )
    }

    private fun openCurrentPageInExternalBrowser() {
        val candidate = SourceWebLoginPolicy.resolveExternalBrowserUrl(popupWebView?.url ?: webView?.url, policy)
        val result = CustomTabsLauncher.openUrlDetailed(activity, candidate)
        if (!result.launched) {
            showInlineErrorBanner(
                localized(
                    "未检测到可用真实浏览器，已阻止跳转到官方 App。请安装/启用浏览器，或在系统应用设置中关闭 SoundCloud 的「打开受支持的链接」后重试，也可返回弹窗复制登录链接。",
                    "No usable real browser was found; bare launch was blocked to prevent app hijacking. " +
                        "Enable a browser or disable SoundCloud's \"Open supported links\" in system settings, " +
                        "or return to copy the login link.",
                ),
            )
        }
    }

    private fun inspectClipboardForVerificationLink() {
        clipboardHelper.inspectForNewVerificationLink() ?: return
        val binding = viewBinding ?: return
        binding.clipboardBannerText.text = localized(
            "检测到 ${policy.displayName} 验证链接，点此在软件内打开完成登录",
            "${policy.displayName} verification link detected — tap to open in app",
        )
        binding.clipboardBanner.visibility = View.VISIBLE
    }

    private fun handlePasteVerificationLinkClick() {
        val (detectedUrl, clipText) = clipboardHelper.resolvePasteClickInput()
        if (detectedUrl != null) {
            loadVerificationUrl(detectedUrl)
            return
        }
        if (!isActiveForWork()) return
        dismissPasteLinkDialog()

        // Fallback modal input if clipboard is empty, Android restricted background read, or user wants to paste manually.
        val alert = SourceWebLoginDialogView.createPasteVerificationLinkDialog(
            activity = activity,
            sourceId = policy.sourceId,
            displayName = policy.displayName,
            initialClipText = clipText,
            isDaylight = resolveDialogIsDaylight(),
            localized = ::localized,
            onSubmitRawText = { rawText ->
                val pastedUrl = clipboardHelper.extractMatchingVerificationUrl(rawText)
                if (pastedUrl != null) {
                    loadVerificationUrl(pastedUrl)
                } else {
                    showInlineErrorBanner(
                        localized(
                            "未识别到有效的 ${policy.displayName} HTTPS 验证链接，请确认完整复制邮件中的链接。",
                            "Could not recognize a valid ${policy.displayName} HTTPS verification URL.",
                        ),
                    )
                }
            },
        )
        alert.setOnDismissListener {
            if (pasteLinkDialog === alert) {
                pasteLinkDialog = null
            }
        }
        pasteLinkDialog = alert
        alert.show()
    }

    internal fun startPolling() {
        cookieCoordinator.startPolling()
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
                        warningLogger(
                            "[SourceWebViewLoginDialog] Detected SoundCloud mobile upsell/spinner; reloading desktop signin",
                            null,
                        )
                        view.settings.userAgentString = SourceWebLoginPolicy.DESKTOP_LOGIN_USER_AGENT
                        view.loadUrl(policy.loginUrl, SourceWebLoginPolicy.buildLoginRequestHeaders())
                    } else {
                        showInlineErrorBanner(
                            localized(
                                "SoundCloud 登录页被移动端引导页拦截。请点下方「在外部浏览器打开」，或关闭弹窗后手动粘贴 Cookie / oauth_token。",
                                "SoundCloud showed a mobile app-upsell page instead of sign-in. " +
                                    "Open in your external browser or paste your oauth_token manually.",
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
        cookieCoordinator.stopPolling()
    }

    internal fun checkCookiesAndMaybeFinish(
        currentUrl: String,
        reschedulePollingOnMiss: Boolean = false,
        onNoValidCookie: (() -> Unit)? = null,
    ): Boolean = cookieCoordinator.checkCookiesAndMaybeFinish(
        currentUrl = currentUrl,
        reschedulePollingOnMiss = reschedulePollingOnMiss,
        onNoValidCookie = onNoValidCookie,
    )

    internal fun persistCapturedCookie(
        rawCookie: String,
        flushCookies: () -> Unit = cookieFlusher,
    ) {
        cookieCoordinator.persistCapturedCookie(rawCookie, flushCookies)
    }

    private fun dispatchFinishIfNotDestroyed() {
        dispatchToMain {
            if (!isDestroyed) {
                finish(authenticated = false, cancelled = true)
            }
        }
    }

    private fun finish(authenticated: Boolean, cancelled: Boolean) {
        if (authenticated) {
            if (!cookieCoordinator.trySettleAuthenticated()) return
        } else {
            val decision = cookieCoordinator.trySettleTerminated()
            if (!decision.settledNow) return
            if (decision.needsCookieRollback) {
                cookieCoordinator.rollbackPersistedCookieAsync()
            }
        }
        cookieCoordinator.clearActiveStatesOnFinish()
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
        backPressedCallback = null
        val currentDialog = dialog
        dialog = null
        runCatching { currentDialog?.dismiss() }
            .onFailure { err -> logStageWarning("finish.dismissDialog", err) }
        onFinished(authenticated, cancelled)
    }

    private fun destroyPopupWebView() {
        cancelGoogleBlockCheck()
        val popup = popupWebView ?: return
        popupWebView = null
        webViewFactory.destroyWebView(popup, stage = "destroyPopupWebView")
        if (!isDestroyed) {
            syncBackInterceptionState()
        }
    }

    private fun destroyWebView() {
        val wv = webView ?: return
        webView = null
        webViewFactory.destroyWebView(wv, stage = "destroyMainWebView")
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
    }
}
