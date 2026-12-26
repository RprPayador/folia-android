package top.izuna.foliamajor.android.source

import android.annotation.SuppressLint
import android.app.Activity
import android.app.AlertDialog
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.Message
import android.util.Log
import android.util.TypedValue
import android.view.Gravity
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
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import androidx.webkit.WebSettingsCompat
import androidx.webkit.WebViewFeature
import java.net.URI
import java.net.URLDecoder
import java.util.Locale
import java.util.concurrent.ExecutorService
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.ThreadFactory
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

data class DetectedVerificationLink(
    val sourceId: String,
    val url: String,
)

enum class LoginUrlAction {
    ALLOW_IN_WEBVIEW,
    BLOCK_CUSTOM_SCHEME,
    FALLBACK_HTTPS_URL,
}

data class LoginNavigationDecision(
    val action: LoginUrlAction,
    val fallbackUrl: String? = null,
    val isOAuthHost: Boolean = false,
)

data class DialogInsetPadding(
    val rootLeft: Int,
    val rootTop: Int,
    val rootRight: Int,
    val rootBottom: Int,
    val toolbarLeft: Int,
    val toolbarTop: Int,
    val toolbarRight: Int,
    val toolbarBottom: Int,
)

enum class LoginBackAction {
    POPUP_GO_BACK,
    CLOSE_POPUP,
    MAIN_GO_BACK,
    DISMISS_DIALOG,
}

enum class RenderProcessGoneTarget {
    POPUP,
    MAIN,
    STALE,
}

enum class RenderProcessGoneOutcome {
    DESTROY_POPUP_AND_NOTIFY,
    RECREATE_MAIN_WEBVIEW,
    FINISH_FAILED,
    IGNORE_STALE,
    CLEANUP_ONLY,
}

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
    internal var mainAllCallbacksRemover: () -> Unit = {
        mainHandler.removeCallbacksAndMessages(null)
    }
    internal var cookieReader: (String) -> String? = { url -> CookieManager.getInstance().getCookie(url) }
    internal var cookieFlusher: () -> Unit = { CookieManager.getInstance().flush() }
    internal var activeUrlProvider: () -> String = { popupWebView?.url ?: webView?.url.orEmpty() }
    internal var lastErrorBannerMessage: String? = null
    private val destroyedState = AtomicBoolean(false)
    private val persistingCookieState = AtomicBoolean(false)
    private val checkingCookiesState = AtomicBoolean(false)
    private val pollingActiveState = AtomicBoolean(false)

    internal val isDestroyed: Boolean
        get() = destroyedState.get()

    internal val persistingCookie: Boolean
        get() = persistingCookieState.get()

    internal val isCheckingCookies: Boolean
        get() = checkingCookiesState.get()

    internal val isPollingActive: Boolean
        get() = pollingActiveState.get()

    private var dialog: ComponentDialog? = null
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
        activeDialog = this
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
        get() = Locale.getDefault().language.lowercase(Locale.US).startsWith("zh")

    private fun localized(zh: String, en: String): String = if (isZh) zh else en

    private fun dp(value: Int): Int =
        TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, value.toFloat(), activity.resources.displayMetrics).toInt()

    private fun pillBackground(fillHex: String, strokeHex: String? = null, radiusDp: Int = 10): GradientDrawable =
        GradientDrawable().apply {
            shape = GradientDrawable.RECTANGLE
            cornerRadius = dp(radiusDp).toFloat()
            setColor(Color.parseColor(fillHex))
            if (strokeHex != null) {
                setStroke(dp(1), Color.parseColor(strokeHex))
            }
        }

    @SuppressLint("SetJavaScriptEnabled")
    fun show() {
        if (!isActiveForWork()) {
            finish(authenticated = false, cancelled = true)
            return
        }
        activateHostBinding()
        val dlg = object : ComponentDialog(activity, android.R.style.Theme_Black_NoTitleBar_Fullscreen) {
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
        dlg.onBackPressedDispatcher.addCallback(
            dlg,
            object : OnBackPressedCallback(true) {
                override fun handleOnBackPressed() {
                    handleBackAction()
                }
            },
        )

        val root = LinearLayout(activity).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(Color.parseColor("#09090b"))
            layoutParams = ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            )
        }

        val toolbarHorizontalPad = dp(10)
        val toolbarVerticalPad = dp(10)
        val toolbar = LinearLayout(activity).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setBackgroundColor(Color.parseColor("#14141a"))
            setPadding(toolbarHorizontalPad, toolbarVerticalPad, toolbarHorizontalPad, toolbarVerticalPad)
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            )
        }

        val back = TextView(activity).apply {
            text = "←"
            setTextColor(Color.parseColor("#e4e4e7"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 18f)
            setPadding(dp(10), dp(6), dp(10), dp(6))
            contentDescription = localized("返回上一步", "Back")
            setOnClickListener { handleBackAction() }
        }

        val titleView = TextView(activity).apply {
            text = localized("${policy.displayName} 登录", "${policy.displayName} Login")
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
            setTypeface(typeface, Typeface.BOLD)
            maxLines = 1
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                marginStart = dp(4)
                marginEnd = dp(6)
            }
        }

        val refreshBtn = TextView(activity).apply {
            text = localized("刷新检查", "Check")
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            setTypeface(typeface, Typeface.BOLD)
            background = pillBackground("#27272a", "#3f3f46")
            setPadding(dp(10), dp(7), dp(10), dp(7))
            setOnClickListener { handleManualRefreshAndCheck() }
        }

        val externalBtn = TextView(activity).apply {
            text = localized("浏览器", "Browser")
            setTextColor(Color.parseColor("#e4e4e7"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            background = pillBackground("#1f1f26", "#3f3f46")
            setPadding(dp(10), dp(7), dp(10), dp(7))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            ).apply { marginStart = dp(6) }
            setOnClickListener { openCurrentPageInExternalBrowser() }
        }

        val closeBtn = TextView(activity).apply {
            text = localized("关闭", "Close")
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
            setTypeface(typeface, Typeface.BOLD)
            setPadding(dp(10), dp(7), dp(8), dp(7))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            ).apply { marginStart = dp(4) }
            setOnClickListener { finish(authenticated = false, cancelled = true) }
        }

        toolbar.addView(back)
        toolbar.addView(titleView)
        toolbar.addView(refreshBtn)
        toolbar.addView(externalBtn)
        toolbar.addView(closeBtn)

        // Compact auxiliary strip: paste verification link + brief Bandcamp/SoundCloud guidance.
        val auxBar = LinearLayout(activity).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            setBackgroundColor(Color.parseColor("#111116"))
            setPadding(dp(12), dp(7), dp(12), dp(7))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            )
        }

        val pasteLinkBtn = TextView(activity).apply {
            text = localized("粘贴验证链接", "Paste Verify Link")
            setTextColor(Color.parseColor("#93c5fd"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            setTypeface(typeface, Typeface.BOLD)
            background = pillBackground("#172554", "#1d4ed8")
            setPadding(dp(10), dp(6), dp(10), dp(6))
            setOnClickListener { handlePasteVerificationLinkClick() }
        }

        val hintText = TextView(activity).apply {
            text = buildGuidanceHint(policy.sourceId)
            setTextColor(Color.parseColor("#a1a1aa"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 11.5f)
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f).apply {
                marginStart = dp(10)
            }
        }

        auxBar.addView(pasteLinkBtn)
        auxBar.addView(hintText)

        // One-tap clipboard detected verification link banner (hidden until detected).
        val clipBanner = LinearLayout(activity).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
            visibility = View.GONE
            setBackgroundColor(Color.parseColor("#0c2b22"))
            setPadding(dp(12), dp(8), dp(12), dp(8))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            )
        }
        val clipText = TextView(activity).apply {
            text = localized("检测到验证链接，点此在软件内打开完成登录", "Verification link detected — tap to open in app")
            setTextColor(Color.parseColor("#a7f3d0"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.5f)
            setTypeface(typeface, Typeface.BOLD)
            layoutParams = LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f)
        }
        val clipOpenBtn = TextView(activity).apply {
            text = localized("立即打开", "Open")
            setTextColor(Color.parseColor("#052e16"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            setTypeface(typeface, Typeface.BOLD)
            background = pillBackground("#34d399", null, 8)
            setPadding(dp(10), dp(6), dp(10), dp(6))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            ).apply { marginStart = dp(8) }
        }
        val openDetectedLink = View.OnClickListener {
            val detected = lastDetectedClipboardUrl
            clipBanner.visibility = View.GONE
            if (!detected.isNullOrBlank()) {
                loadVerificationUrl(detected)
            }
        }
        clipBanner.setOnClickListener(openDetectedLink)
        clipOpenBtn.setOnClickListener(openDetectedLink)
        clipBanner.addView(clipText)
        clipBanner.addView(clipOpenBtn)

        // Inline load/OAuth error guidance banner (never leave a blank white screen).
        val errBanner = LinearLayout(activity).apply {
            orientation = LinearLayout.VERTICAL
            visibility = View.GONE
            setBackgroundColor(Color.parseColor("#3b1d0c"))
            setPadding(dp(12), dp(10), dp(12), dp(10))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            )
        }
        val errText = TextView(activity).apply {
            setTextColor(Color.parseColor("#fde68a"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.5f)
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            )
        }
        val errActions = LinearLayout(activity).apply {
            orientation = LinearLayout.HORIZONTAL
            setPadding(0, dp(8), 0, 0)
        }
        val errEmailBtn = TextView(activity).apply {
            text = localized("改用邮箱密码登录", "Use Email & Password")
            setTextColor(Color.parseColor("#052e16"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            setTypeface(typeface, Typeface.BOLD)
            background = pillBackground("#34d399", null, 8)
            setPadding(dp(12), dp(6), dp(12), dp(6))
            visibility = View.GONE
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            ).apply { marginEnd = dp(8) }
            setOnClickListener {
                errBanner.visibility = View.GONE
                destroyPopupWebView()
                webView?.requestFocus()
            }
        }
        val errBrowserBtn = TextView(activity).apply {
            text = localized("用系统浏览器打开", "Open in Browser")
            setTextColor(Color.parseColor("#18181b"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            setTypeface(typeface, Typeface.BOLD)
            background = pillBackground("#fbbf24", null, 8)
            setPadding(dp(12), dp(6), dp(12), dp(6))
            setOnClickListener { openCurrentPageInExternalBrowser() }
        }
        val errRetryBtn = TextView(activity).apply {
            text = localized("重试页面", "Reload")
            setTextColor(Color.parseColor("#fef3c7"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12f)
            background = pillBackground("#5c2d13", "#d97706", 8)
            setPadding(dp(12), dp(6), dp(12), dp(6))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            ).apply { marginStart = dp(8) }
            setOnClickListener {
                errBanner.visibility = View.GONE
                val active = popupWebView ?: webView
                if (active != null) {
                    active.reload()
                } else if (webContainer != null && !recreateMainWebView(policy.loginUrl)) {
                    finish(authenticated = false, cancelled = false)
                }
            }
        }
        errActions.addView(errEmailBtn)
        errActions.addView(errBrowserBtn)
        errActions.addView(errRetryBtn)
        errBanner.addView(errText)
        errBanner.addView(errActions)

        val progress = ProgressBar(activity, null, android.R.attr.progressBarStyleHorizontal).apply {
            max = 100
            progress = 0
            visibility = View.GONE
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                dp(3),
            )
        }

        val container = FrameLayout(activity).apply {
            setBackgroundColor(Color.parseColor("#09090b"))
            layoutParams = LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                0,
                1f,
            )
        }

        val wv = createConfiguredWebView(isPopup = false)
        container.addView(
            wv,
            FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            ),
        )

        root.addView(toolbar)
        root.addView(auxBar)
        root.addView(clipBanner)
        root.addView(errBanner)
        root.addView(progress)
        root.addView(container)

        dlg.setContentView(root)
        dlg.window?.let { configureDialogWindowEdgeToEdge(it) }
        ViewCompat.setOnApplyWindowInsetsListener(root) { view, windowInsets ->
            val systemBarsAndCutout = windowInsets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout(),
            )
            val imeInsets = windowInsets.getInsets(WindowInsetsCompat.Type.ime())
            val padding = computeDialogInsetPadding(
                systemBarsAndCutoutLeft = systemBarsAndCutout.left,
                systemBarsAndCutoutTop = systemBarsAndCutout.top,
                systemBarsAndCutoutRight = systemBarsAndCutout.right,
                systemBarsAndCutoutBottom = systemBarsAndCutout.bottom,
                imeBottom = imeInsets.bottom,
                baseToolbarHorizontalPx = toolbarHorizontalPad,
                baseToolbarVerticalPx = toolbarVerticalPad,
            )
            if (
                toolbar.paddingLeft != padding.toolbarLeft ||
                toolbar.paddingTop != padding.toolbarTop ||
                toolbar.paddingRight != padding.toolbarRight ||
                toolbar.paddingBottom != padding.toolbarBottom
            ) {
                toolbar.setPadding(
                    padding.toolbarLeft,
                    padding.toolbarTop,
                    padding.toolbarRight,
                    padding.toolbarBottom,
                )
            }
            if (
                view.paddingLeft != padding.rootLeft ||
                view.paddingTop != padding.rootTop ||
                view.paddingRight != padding.rootRight ||
                view.paddingBottom != padding.rootBottom
            ) {
                view.setPadding(
                    padding.rootLeft,
                    padding.rootTop,
                    padding.rootRight,
                    padding.rootBottom,
                )
            }
            WindowInsetsCompat.CONSUMED
        }
        dlg.setOnCancelListener { finish(authenticated = false, cancelled = true) }
        dlg.setOnDismissListener {
            finish(authenticated = false, cancelled = true)
        }

        dialog = dlg
        webContainer = container
        webView = wv
        progressBar = progress
        backBtn = back
        hintBanner = auxBar
        hintTextView = hintText
        clipboardBanner = clipBanner
        clipboardBannerText = clipText
        errorBanner = errBanner
        errorBannerText = errText
        errorEmailFallbackBtn = errEmailBtn
        activeDialog = this

        val startUrl = initialUrl?.takeIf { isVerificationUrlForSource(policy.sourceId, it) } ?: policy.loginUrl
        dlg.show()
        ViewCompat.requestApplyInsets(root)
        if (clearExistingCookies) {
            scheduleInitialCookieClear(
                clearCookies = { clearAuthSessionCookies(policy) },
                onReady = {
                    if (webView !== wv) return@scheduleInitialCookieClear
                    wv.loadUrl(startUrl, buildLoginRequestHeaders())
                    startPolling()
                },
            )
        } else {
            wv.loadUrl(startUrl, buildLoginRequestHeaders())
            startPolling()
        }
        inspectClipboardForVerificationLink()
    }

    internal fun scheduleInitialCookieClear(
        clearCookies: () -> Unit = { clearAuthSessionCookies(policy) },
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
        val isSoundCloud = policy.sourceId.equals("soundcloud", ignoreCase = true)
        wv.setBackgroundColor(if (isSoundCloud && !isPopup) Color.parseColor("#111116") else Color.WHITE)
        wv.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            @Suppress("DEPRECATION")
            databaseEnabled = true
            javaScriptCanOpenWindowsAutomatically = true
            setSupportMultipleWindows(true)
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            userAgentString = resolveLoginUserAgent(policy.sourceId, userAgentString)
            useWideViewPort = true
            loadWithOverviewMode = true
            setSupportZoom(true)
            builtInZoomControls = true
            displayZoomControls = false
        }

        // Prevent Android WebView from broadcasting the app package name in `X-Requested-With` to auth hosts.
        try {
            if (WebViewFeature.isFeatureSupported(WebViewFeature.REQUESTED_WITH_HEADER_ALLOW_LIST)) {
                WebSettingsCompat.setRequestedWithHeaderOriginAllowList(wv.settings, emptySet())
            }
        } catch (_: Throwable) {
            // Best-effort hardening when AndroidX WebKit feature is unavailable on older WebView builds.
        }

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
                val decision = classifyLoginNavigationUrl(targetUrl, policy)
                return when (decision.action) {
                    LoginUrlAction.ALLOW_IN_WEBVIEW -> {
                        checkCookiesAndMaybeFinish(targetUrl)
                        false
                    }
                    LoginUrlAction.FALLBACK_HTTPS_URL -> {
                        val fallback = decision.fallbackUrl
                        if (!fallback.isNullOrBlank()) {
                            view?.loadUrl(fallback)
                        }
                        true
                    }
                    LoginUrlAction.BLOCK_CUSTOM_SCHEME -> {
                        // Intercept intent:// or custom app schemes so WebView never flashes ERR_UNKNOWN_URL_SCHEME.
                        val scheme = targetUrl.substringBefore(':', "").lowercase(Locale.US)
                        Log.d(TAG, "[SourceWebViewLoginDialog] Blocked non-web scheme=$scheme during ${policy.sourceId} login")
                        true
                    }
                }
            }

            override fun doUpdateVisitedHistory(view: WebView?, url: String?, isReload: Boolean) {
                super.doUpdateVisitedHistory(view, url, isReload)
                val safeUrl = url.orEmpty()
                if (isGoogleOAuthUrl(safeUrl) && view != null) {
                    if (isGoogleOAuthBlockedUrl(safeUrl)) {
                        showGoogleWebViewBlockedBanner()
                    } else {
                        scheduleGoogleWebViewBlockCheck(view, safeUrl)
                    }
                }
            }

            override fun onPageFinished(view: WebView?, url: String?) {
                super.onPageFinished(view, url)
                val safeUrl = url.orEmpty()
                if (safeUrl.startsWith("https://")) {
                    updateContextualGuidance(safeUrl)
                    if (!isPopup && policy.sourceId.equals("soundcloud", ignoreCase = true) && view != null) {
                        if (isSoundCloudDesktopSigninUrl(safeUrl)) {
                            view.evaluateJavascript(SOUNDCLOUD_SIGNIN_FIT_SCRIPT, null)
                        }
                        scheduleSoundCloudUpsellWatchdog(view, safeUrl)
                    }
                    // Google serves disallowed_useragent / "This browser or app may not be secure" with HTTP 200
                    // (often rendered asynchronously by the accounts.google.com SPA in the user's locale).
                    if (isGoogleOAuthUrl(safeUrl) && view != null) {
                        if (isGoogleOAuthBlockedUrl(safeUrl)) {
                            showGoogleWebViewBlockedBanner()
                        } else {
                            probeGoogleWebViewBlock(view)
                            scheduleGoogleWebViewBlockCheck(view, safeUrl)
                        }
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
                if (request?.isForMainFrame != true) return
                val failingUrl = request.url?.toString().orEmpty()
                val desc = error?.description?.toString().orEmpty()
                showInlineErrorBanner(
                    if (isGoogleOAuthUrl(failingUrl)) {
                        localized(
                            "Google 登录页在内置网页中加载受限（$desc）。可改用邮箱密码登录，或点击下方「在外部浏览器打开」。",
                            "Google sign-in could not load in the embedded WebView ($desc). Use email/password login or open in your external browser.",
                        )
                    } else {
                        localized(
                            "登录页面加载失败（$desc）。请点「重试页面」，或切换到外部浏览器完成登录。",
                            "Login page failed to load ($desc). Tap Reload or continue in your external browser.",
                        )
                    },
                )
            }

            override fun onReceivedHttpError(
                view: WebView?,
                request: WebResourceRequest?,
                errorResponse: WebResourceResponse?,
            ) {
                super.onReceivedHttpError(view, request, errorResponse)
                if (request?.isForMainFrame != true) return
                val status = errorResponse?.statusCode ?: return
                val failingUrl = request.url?.toString().orEmpty()
                if (status == 403 && isGoogleOAuthUrl(failingUrl)) {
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
                val didCrash = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) detail?.didCrash() else null
                val priorityAtExit = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                    detail?.rendererPriorityAtExit()
                } else {
                    null
                }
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

    @Suppress("DEPRECATION")
    private fun configureDialogWindowEdgeToEdge(window: Window) {
        WindowCompat.setDecorFitsSystemWindows(window, false)
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.VANILLA_ICE_CREAM) {
            window.statusBarColor = Color.TRANSPARENT
            window.navigationBarColor = Color.TRANSPARENT
        }
        WindowInsetsControllerCompat(window, window.decorView).apply {
            isAppearanceLightStatusBars = false
            isAppearanceLightNavigationBars = false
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
        val outcome = resolveRenderProcessGoneOutcome(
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
                val recoveryUrl = resolveRenderProcessRecoveryUrl(currentUrl, policy)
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
        replacement.loadUrl(targetUrl, buildLoginRequestHeaders())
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

    private fun updateContextualGuidance(url: String) {
        if (isVerificationStepUrl(policy.sourceId, url)) {
            hintTextView?.text = localized(
                "请复制邮件里的验证链接点「粘贴验证链接」打开，或在外部点完后点右上角「刷新检查」。",
                "Copy the email verification link and tap Paste Verify Link, or tap Check after verifying.",
            )
            hintTextView?.setTextColor(Color.parseColor("#fde68a"))
        } else {
            hintTextView?.text = buildGuidanceHint(policy.sourceId)
            hintTextView?.setTextColor(Color.parseColor("#a1a1aa"))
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
            if (isGoogleWebViewBlockedText(raw)) {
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
            if (isGoogleOAuthBlockedUrl(view.url ?: url)) {
                showGoogleWebViewBlockedBanner()
                return@Runnable
            }
            probeGoogleWebViewBlock(view)
        }
        googleBlockCheckRunnable = task
        mainHandler.postDelayed(task, 650L)
    }

    private fun cancelGoogleBlockCheck() {
        googleBlockCheckRunnable?.let { mainHandler.removeCallbacks(it) }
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
                        if (shouldReloadOnResume(policy.sourceId, currentActive.url.orEmpty(), elapsedMs)) {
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
        if (!isVerificationUrlForSource(policy.sourceId, clean)) return false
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
                currentWebView.loadUrl(clean, buildLoginRequestHeaders())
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
            resolveBackAction(
                hasPopupWebView = popup != null,
                popupCanGoBack = popup?.canGoBack() == true,
                mainCanGoBack = main?.canGoBack() == true,
            )
        ) {
            LoginBackAction.POPUP_GO_BACK -> popup?.goBack()
            LoginBackAction.CLOSE_POPUP -> {
                destroyPopupWebView()
                webView?.requestFocus()
                checkCookiesAndMaybeFinish(webView?.url.orEmpty())
            }
            LoginBackAction.MAIN_GO_BACK -> main?.goBack()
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
        val candidate = resolveExternalBrowserUrl(popupWebView?.url ?: webView?.url, policy)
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
        val detected = extractVerificationLink(clipText, preferredSourceId = policy.sourceId) ?: return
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
        val detected = extractVerificationLink(clipText, preferredSourceId = policy.sourceId)
        if (detected != null && detected.sourceId == policy.sourceId) {
            loadVerificationUrl(detected.url)
            return
        }

        if (!isActiveForWork()) return
        dismissPasteLinkDialog()

        // Fallback modal input if clipboard is empty, Android restricted background read, or user wants to paste manually.
        val input = EditText(activity).apply {
            hint = "https://${if (policy.sourceId == "bandcamp") "bandcamp.com" else "soundcloud.com"}/..."
            setSingleLine(true)
            setText(clipText.orEmpty())
        }
        val alert = AlertDialog.Builder(activity)
            .setTitle(localized("粘贴 ${policy.displayName} 验证链接", "Paste ${policy.displayName} Verification Link"))
            .setMessage(
                localized(
                    "粘贴邮件中的 ${policy.displayName} 登录验证链接，Folia 将在内置网页直接打开并自动完成登录。",
                    "Paste the ${policy.displayName} email verification URL to open it directly inside Folia.",
                ),
            )
            .setView(input)
            .setNegativeButton(localized("取消", "Cancel"), null)
            .setPositiveButton(localized("打开验证", "Open Link")) { _, _ ->
                val pasted = extractVerificationLink(input.text?.toString(), preferredSourceId = policy.sourceId)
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
            view.evaluateJavascript(SOUNDCLOUD_UPSELL_DETECT_SCRIPT) { raw ->
                if (!isActiveForWork() || view !== webView) return@evaluateJavascript
                val result = raw?.trim()?.trim('"').orEmpty()
                if (result == "upsell" || (isSoundCloudMobileHost(loadedUrl) && result != "ready")) {
                    if (!soundCloudDesktopFallbackAttempted) {
                        soundCloudDesktopFallbackAttempted = true
                        Log.w(TAG, "[SourceWebViewLoginDialog] Detected SoundCloud mobile upsell/spinner; reloading desktop signin")
                        view.settings.userAgentString = DESKTOP_LOGIN_USER_AGENT
                        view.loadUrl(policy.loginUrl, buildLoginRequestHeaders())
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
        mainHandler.postDelayed(task, 3000L)
    }

    private fun cancelSoundCloudUpsellWatchdog() {
        soundCloudUpsellWatchdog?.let { mainHandler.removeCallbacks(it) }
        soundCloudUpsellWatchdog = null
    }

    internal fun stopPolling() {
        pollingActiveState.set(false)
        pollRunnable?.let { mainCallbacksRemover(it) }
        pollRunnable = null
        cancelSoundCloudUpsellWatchdog()
        cancelGoogleBlockCheck()
        mainAllCallbacksRemover()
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
            if (isAllowedCookieCaptureUrl(currentUrl, policy)) add(currentUrl)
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
                    if (isCapturedAuthCookieValid(rawCookie, policy.requiredCookieName) && !rawCookie.isNullOrBlank()) {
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
        if (!persistingCookieState.compareAndSet(false, true)) return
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
            persistingCookieState.set(false)
            dispatchToMain {
                persistingCookieState.set(false)
                if (isActiveForWork()) {
                    showInlineErrorBanner(message)
                }
            }
        }
        submitIoTask(
            taskName = "persistCapturedCookie",
            onRejected = {
                persistingCookieState.set(false)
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
                if (!isActiveForWork()) {
                    persistingCookieState.set(false)
                    return@submitIoTask
                }
                secretStore.saveCookie(policy.sourceId, rawCookie)
                dispatchToMain {
                    persistingCookieState.set(false)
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

    private fun finish(authenticated: Boolean, cancelled: Boolean) {
        if (!destroyedState.compareAndSet(false, true)) return
        pollingActiveState.set(false)
        checkingCookiesState.set(false)
        persistingCookieState.set(false)
        detachHostLifecycleObserver()
        if (activeDialog === this) {
            activeDialog = null
        }
        stopPolling()
        dismissPasteLinkDialog()
        destroyPopupWebView()
        destroyWebView()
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

        const val MAX_MAIN_RENDERER_RECOVERY_ATTEMPTS = 1

        /**
         * Computes root and toolbar paddings for Edge-to-Edge dialog layout:
         * - Top safe-area / display-cutout inset is added to the toolbar's top padding so the dark toolbar
         *   background extends naturally behind the status bar.
         * - Left/right safe-area insets and `max(systemBarsAndCutoutBottom, imeBottom)` (never summed)
         *   are applied to the root container so bottom controls and login forms clear both gesture bars and IME.
         */
        fun computeDialogInsetPadding(
            systemBarsAndCutoutLeft: Int,
            systemBarsAndCutoutTop: Int,
            systemBarsAndCutoutRight: Int,
            systemBarsAndCutoutBottom: Int,
            imeBottom: Int,
            baseToolbarHorizontalPx: Int,
            baseToolbarVerticalPx: Int,
        ): DialogInsetPadding {
            val safeLeft = maxOf(0, systemBarsAndCutoutLeft)
            val safeTop = maxOf(0, systemBarsAndCutoutTop)
            val safeRight = maxOf(0, systemBarsAndCutoutRight)
            val safeBottom = maxOf(0, maxOf(systemBarsAndCutoutBottom, imeBottom))
            val baseH = maxOf(0, baseToolbarHorizontalPx)
            val baseV = maxOf(0, baseToolbarVerticalPx)
            return DialogInsetPadding(
                rootLeft = safeLeft,
                rootTop = 0,
                rootRight = safeRight,
                rootBottom = safeBottom,
                toolbarLeft = baseH,
                toolbarTop = baseV + safeTop,
                toolbarRight = baseH,
                toolbarBottom = baseV,
            )
        }

        /** Resolves back-navigation precedence across OAuth popup WebView, main WebView, and dialog dismissal. */
        fun resolveBackAction(
            hasPopupWebView: Boolean,
            popupCanGoBack: Boolean,
            mainCanGoBack: Boolean,
        ): LoginBackAction = when {
            hasPopupWebView && popupCanGoBack -> LoginBackAction.POPUP_GO_BACK
            hasPopupWebView -> LoginBackAction.CLOSE_POPUP
            mainCanGoBack -> LoginBackAction.MAIN_GO_BACK
            else -> LoginBackAction.DISMISS_DIALOG
        }

        /** Decides how to handle a WebView renderer exit without crashing the host application process. */
        fun resolveRenderProcessGoneOutcome(
            target: RenderProcessGoneTarget,
            settled: Boolean,
            hostAlive: Boolean,
            mainGoneCountAfterEvent: Int,
            maxMainRecoveryAttempts: Int = MAX_MAIN_RENDERER_RECOVERY_ATTEMPTS,
        ): RenderProcessGoneOutcome {
            if (target == RenderProcessGoneTarget.STALE) {
                return RenderProcessGoneOutcome.IGNORE_STALE
            }
            if (settled || !hostAlive) {
                return RenderProcessGoneOutcome.CLEANUP_ONLY
            }
            return when (target) {
                RenderProcessGoneTarget.POPUP -> RenderProcessGoneOutcome.DESTROY_POPUP_AND_NOTIFY
                RenderProcessGoneTarget.MAIN -> {
                    if (mainGoneCountAfterEvent <= maxMainRecoveryAttempts) {
                        RenderProcessGoneOutcome.RECREATE_MAIN_WEBVIEW
                    } else {
                        RenderProcessGoneOutcome.FINISH_FAILED
                    }
                }
                RenderProcessGoneTarget.STALE -> RenderProcessGoneOutcome.IGNORE_STALE
            }
        }

        /**
         * Chooses a safe HTTPS recovery URL after the main login WebView renderer terminates.
         * Keeps only validated HTTPS URLs belonging to the source's authenticated cookie domains;
         * falls back to [SourceProxyPolicy.loginUrl] otherwise.
         */
        fun resolveRenderProcessRecoveryUrl(
            currentUrl: String?,
            policy: SourceProxyPolicy,
        ): String {
            val trimmed = currentUrl?.trim().orEmpty()
            if (trimmed.isEmpty()) return policy.loginUrl
            return if (isAllowedCookieCaptureUrl(trimmed, policy)) trimmed else policy.loginUrl
        }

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

        /**
         * Clean desktop Chrome User-Agent used for SoundCloud sign-in so `https://soundcloud.com/signin`
         * responds with HTTP 200 and mounts the real `secure.soundcloud.com/web-auth` form instead of
         * 307-redirecting to `m.soundcloud.com/signin` (whose Next.js shell stalls on a spinner +
         * "Enjoy the full SoundCloud experience in the app" upsell page inside Android WebView).
         */
        const val DESKTOP_LOGIN_USER_AGENT =
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"

        private val SOUNDCLOUD_AUTH_COOKIE_NAMES = setOf(
            "oauth_token",
            "oauth_session",
            "connect_session",
        )

        // Fits SoundCloud's desktop `secure.soundcloud.com/web-auth` iframe cleanly to phone & tablet viewports
        // while keeping the parent `soundcloud.com/signin` document alive so PKCE sessionStorage & cookies work.
        private const val SOUNDCLOUD_SIGNIN_FIT_SCRIPT =
            "(function(){" +
                "if(!document.querySelector('meta[name=\"viewport\"]')){" +
                "var m=document.createElement('meta');m.name='viewport';m.content='width=device-width, initial-scale=1.0';document.head&&document.head.appendChild(m);" +
                "}" +
                "function fit(){" +
                "var f=document.querySelector('iframe[src*=\"secure.soundcloud.com/web-auth\"]');" +
                "if(!f)return false;" +
                "var el=f.parentElement;" +
                "while(el&&el!==document.documentElement){" +
                "el.style.setProperty('transform','none','important');" +
                "el.style.setProperty('min-width','0','important');" +
                "el.style.setProperty('max-width','100vw','important');" +
                "el.style.setProperty('left','0','important');" +
                "el.style.setProperty('margin','0','important');" +
                "el.style.setProperty('padding','0','important');" +
                "el=el.parentElement;" +
                "}" +
                "document.documentElement.style.setProperty('min-width','0','important');" +
                "document.documentElement.style.setProperty('overflow-x','hidden','important');" +
                "document.body&&document.body.style.setProperty('min-width','0','important');" +
                "document.body&&document.body.style.setProperty('overflow-x','hidden','important');" +
                "f.style.setProperty('position','fixed','important');" +
                "f.style.setProperty('top','0','important');" +
                "f.style.setProperty('left','0','important');" +
                "f.style.setProperty('width','100vw','important');" +
                "f.style.setProperty('height','100vh','important');" +
                "f.style.setProperty('max-width','100vw','important');" +
                "f.style.setProperty('max-height','100vh','important');" +
                "f.style.setProperty('border','0','important');" +
                "f.style.setProperty('z-index','2147483000','important');" +
                "return true;" +
                "}" +
                "if(!fit()){var n=0;var iv=setInterval(function(){n++;if(fit()||n>40)clearInterval(iv);},250);}" +
                "})();"

        private const val SOUNDCLOUD_UPSELL_DETECT_SCRIPT =
            "(function(){" +
                "if(document.querySelector('iframe[src*=\"secure.soundcloud.com/web-auth\"]')||document.querySelector('input[name=\"email\"],input[type=\"email\"],input[type=\"password\"]'))return 'ready';" +
                "var t=(document.body&&document.body.innerText)||'';" +
                "if(/enjoy the full soundcloud experience in the app|get it on/i.test(t))return 'upsell';" +
                "return 'pending';" +
                "})();"

        @Volatile
        var activeDialog: SourceWebViewLoginDialog? = null
            private set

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

        private val URL_EXTRACT_REGEX = Regex("https://[^\\s<>\"'\\)\\]]+", RegexOption.IGNORE_CASE)
        private val GOOGLE_DOMAIN_REGEX = Regex("^(?:[a-z0-9-]+\\.)?google(?:\\.[a-z]{2,3}){1,2}$", RegexOption.IGNORE_CASE)
        private val OAUTH_EXACT_HOSTS = setOf(
            "accounts.google.com",
            "accounts.youtube.com",
            "appleid.apple.com",
            "idmsa.apple.com",
            "challenges.cloudflare.com",
        )
        private val OAUTH_HOST_SUFFIXES = setOf(
            ".google.com",
            ".gstatic.com",
            ".googleusercontent.com",
            ".googleapis.com",
            ".apple.com",
            ".icloud.com",
            ".facebook.com",
            ".fbcdn.net",
            ".cloudflare.com",
            ".hcaptcha.com",
            ".recaptcha.net",
            ".arkoselabs.com",
            ".funcaptcha.com",
            ".cloudfront.net",
            ".soundcloud.cloud",
            ".datadome.co",
            ".auth0.com",
            ".okta.com",
        )

        private val GOOGLE_BLOCKED_TEXT_REGEX = Regex(
            "disallowed_useragent|couldn.?t sign you in|browser or app may not be secure|try using a different browser|" +
                "此浏览器或应用可能不安全|浏览器或应用可能不安全|请尝试使用其他浏览器|" +
                "這個瀏覽器或應用程式可能不安全|請嘗試使用其他瀏覽器|" +
                "このブラウザまたはアプリは安全でない可能性があります",
            RegexOption.IGNORE_CASE,
        )

        /** Builds standard browser request headers (including locale-aware `Accept-Language`) for login navigations. */
        fun buildLoginRequestHeaders(locale: Locale = Locale.getDefault()): Map<String, String> {
            val lang = locale.language.lowercase(Locale.US)
            val country = locale.country.uppercase(Locale.US)
            val acceptLanguage = when {
                lang == "zh" && (country == "TW" || country == "HK" || country == "MO") ->
                    "zh-TW,zh;q=0.9,en-US;q=0.8,en;q=0.7"
                lang == "zh" ->
                    "zh-CN,zh;q=0.9,en-US;q=0.8,en;q=0.7"
                lang.isNotEmpty() && lang != "en" -> {
                    val tag = if (country.isNotEmpty()) "$lang-$country" else lang
                    "$tag,$lang;q=0.9,en-US;q=0.8,en;q=0.7"
                }
                else -> "en-US,en;q=0.9"
            }
            return mapOf("Accept-Language" to acceptLanguage)
        }

        /** True when a Google OAuth URL explicitly indicates an embedded WebView rejection. */
        fun isGoogleOAuthBlockedUrl(rawUrl: String?): Boolean {
            val trimmed = rawUrl?.trim().orEmpty()
            if (trimmed.isEmpty() || !isGoogleOAuthUrl(trimmed)) return false
            val lower = trimmed.lowercase(Locale.US)
            return lower.contains("disallowed_useragent") || lower.contains("/signin/rejected")
        }

        /** True when rendered Google OAuth page text (EN/ZH-CN/ZH-TW/JA) indicates WebView rejection. */
        fun isGoogleWebViewBlockedText(rawText: String?): Boolean {
            val trimmed = rawText?.trim().orEmpty()
            if (trimmed.isEmpty() || trimmed == "null") return false
            val decoded = if (trimmed.length >= 2 && trimmed.startsWith("\"") && trimmed.endsWith("\"")) {
                try {
                    org.json.JSONArray("[$trimmed]").optString(0, trimmed)
                } catch (_: Exception) {
                    trimmed
                }
            } else {
                trimmed
            }
            return GOOGLE_BLOCKED_TEXT_REGEX.containsMatchIn(decoded)
        }

        /**
         * Chooses the safest HTTPS URL when handing off to the system browser / Chrome Custom Tabs.
         * Never hands off a dead Google OAuth popup URL (whose `window.opener` cannot survive across browser sandboxes);
         * falls back to the source's main login page instead.
         */
        fun resolveExternalBrowserUrl(currentUrl: String?, policy: SourceProxyPolicy): String {
            val trimmed = currentUrl?.trim().orEmpty()
            if (!trimmed.startsWith("https://", ignoreCase = true)) {
                return policy.loginUrl
            }
            if (isGoogleOAuthUrl(trimmed)) {
                return policy.loginUrl
            }
            return trimmed
        }

        /**
         * True only when `rawUrl` is a valid HTTPS URL (without userinfo) whose normalized host
         * is explicitly authorized for cookie attachment by `policy.shouldAttachCookie(host)`.
         * Prevents cross-origin cookie capture and session fixation from untrusted HTTPS pages.
         */
        fun isAllowedCookieCaptureUrl(rawUrl: String?, policy: SourceProxyPolicy): Boolean {
            val trimmed = rawUrl?.trim().orEmpty()
            if (trimmed.isEmpty()) return false
            val uri = try {
                URI(trimmed)
            } catch (_: Exception) {
                return false
            }
            val scheme = uri.scheme?.lowercase(Locale.US).orEmpty()
            if (scheme != "https") return false
            if (uri.rawUserInfo != null) return false
            val host = uri.host?.lowercase(Locale.US).orEmpty()
            if (host.isEmpty()) return false
            return policy.shouldAttachCookie(host)
        }

        /**
         * Syntax-only check for HTTP(S) URLs safe to pass to Android CookieManager.getCookie().
         * Callers capturing authentication cookies MUST use [isAllowedCookieCaptureUrl] instead.
         */
        fun isHttpCookieCheckUrl(rawUrl: String?): Boolean {
            val trimmed = rawUrl?.trim().orEmpty()
            return trimmed.startsWith("https://", ignoreCase = true) ||
                trimmed.startsWith("http://", ignoreCase = true)
        }

        /**
         * Resolves the WebView User-Agent for a specific source login flow.
         * SoundCloud uses a clean desktop Chrome UA to bypass `m.soundcloud.com`'s app-upsell shell
         * and load `soundcloud.com/signin` + its embedded `secure.soundcloud.com/web-auth` form directly.
         */
        fun resolveLoginUserAgent(sourceId: String, rawUa: String?): String {
            if (sourceId.trim().equals("soundcloud", ignoreCase = true)) {
                return DESKTOP_LOGIN_USER_AGENT
            }
            return sanitizeLoginUserAgent(rawUa)
        }

        internal fun isSoundCloudDesktopSigninUrl(rawUrl: String?): Boolean {
            val host = tryParseHost(rawUrl?.trim().orEmpty())?.lowercase(Locale.US).orEmpty()
            return host == "soundcloud.com" || host == "www.soundcloud.com"
        }

        internal fun isSoundCloudMobileHost(rawUrl: String?): Boolean {
            val host = tryParseHost(rawUrl?.trim().orEmpty())?.lowercase(Locale.US).orEmpty()
            return host == "m.soundcloud.com" || host == "mobi.soundcloud.com"
        }

        /**
         * Strips Android WebView markers (`; wv`, `Version/x.y`) that Google OAuth rejects with
         * `403 disallowed_useragent`, falling back to a clean mobile Chrome User-Agent.
         */
        fun sanitizeLoginUserAgent(rawUa: String?): String {
            val trimmed = rawUa?.trim().orEmpty()
            if (trimmed.isEmpty()) return SourceProxyRegistry.DEFAULT_USER_AGENT
            val cleaned = trimmed
                .replace(Regex(";\\s*wv(?=\\))", RegexOption.IGNORE_CASE), "")
                .replace(Regex("\\bwv\\b", RegexOption.IGNORE_CASE), "")
                .replace(Regex("\\s*Version/\\d+(?:\\.\\d+)*", RegexOption.IGNORE_CASE), "")
                .replace(Regex("\\s{2,}"), " ")
                .trim()
            if (cleaned.isEmpty() || !cleaned.contains("Chrome/", ignoreCase = true)) {
                return SourceProxyRegistry.DEFAULT_USER_AGENT
            }
            return cleaned
        }

        /** True when `host` belongs to a trusted third-party OAuth / CAPTCHA / SSO domain used during sign-in. */
        fun isAllowedOAuthHost(rawHost: String?): Boolean {
            val host = rawHost?.trim()?.lowercase(Locale.US).orEmpty()
            if (host.isEmpty()) return false
            if (OAUTH_EXACT_HOSTS.contains(host)) return true
            if (OAUTH_HOST_SUFFIXES.any { suffix -> host.endsWith(suffix) }) return true
            return GOOGLE_DOMAIN_REGEX.matches(host)
        }

        /** True when `rawUrl` points to a Google OAuth endpoint. */
        fun isGoogleOAuthUrl(rawUrl: String?): Boolean {
            val uri = try {
                URI(rawUrl?.trim().orEmpty())
            } catch (_: Exception) {
                return false
            }
            val host = uri.host?.lowercase(Locale.US).orEmpty()
            return host == "accounts.google.com" || GOOGLE_DOMAIN_REGEX.matches(host)
        }

        /**
         * Classifies a WebView navigation request during source login:
         * - Allows source policy hosts and OAuth/CAPTCHA hosts inside the WebView.
         * - Extracts HTTPS `browser_fallback_url` from Android `intent://` links when whitelisted.
         * - Blocks custom app schemes (`intent://`, `bandcamp://`, `soundcloud://`, `market://`, etc.)
         *   so WebView never renders `ERR_UNKNOWN_URL_SCHEME` white screens.
         */
        fun classifyLoginNavigationUrl(rawUrl: String?, policy: SourceProxyPolicy): LoginNavigationDecision {
            val url = rawUrl?.trim().orEmpty()
            if (url.isEmpty()) return LoginNavigationDecision(LoginUrlAction.BLOCK_CUSTOM_SCHEME)
            if (url.equals("about:blank", ignoreCase = true)) {
                return LoginNavigationDecision(LoginUrlAction.ALLOW_IN_WEBVIEW)
            }
            if (url.startsWith("intent://", ignoreCase = true)) {
                val fallback = extractIntentBrowserFallbackUrl(url)
                if (fallback != null && isAllowedLoginHttpUrl(fallback, policy)) {
                    return LoginNavigationDecision(
                        action = LoginUrlAction.FALLBACK_HTTPS_URL,
                        fallbackUrl = fallback,
                        isOAuthHost = isAllowedOAuthHost(tryParseHost(fallback)),
                    )
                }
                return LoginNavigationDecision(LoginUrlAction.BLOCK_CUSTOM_SCHEME)
            }
            val uri = try {
                URI(url)
            } catch (_: Exception) {
                return LoginNavigationDecision(LoginUrlAction.BLOCK_CUSTOM_SCHEME)
            }
            val scheme = uri.scheme?.lowercase(Locale.US).orEmpty()
            if (scheme != "https" && scheme != "http") {
                return LoginNavigationDecision(LoginUrlAction.BLOCK_CUSTOM_SCHEME)
            }
            val host = uri.host?.lowercase(Locale.US).orEmpty()
            if (host.isEmpty()) {
                return LoginNavigationDecision(LoginUrlAction.BLOCK_CUSTOM_SCHEME)
            }
            val oauth = isAllowedOAuthHost(host)
            // Allow standard HTTPS navigations in the user-driven login WebView so intermediate OAuth/SSO/bot-check
            // redirects never hang blank; Keystore capture still strictly reads policy.loginCookieDomain only.
            if (scheme == "https" || policy.isHostAllowed(host) || oauth) {
                return LoginNavigationDecision(
                    action = LoginUrlAction.ALLOW_IN_WEBVIEW,
                    isOAuthHost = oauth,
                )
            }
            return LoginNavigationDecision(LoginUrlAction.BLOCK_CUSTOM_SCHEME)
        }

        private fun tryParseHost(rawUrl: String): String? = try {
            URI(rawUrl).host
        } catch (_: Exception) {
            null
        }

        private fun isAllowedLoginHttpUrl(rawUrl: String, policy: SourceProxyPolicy): Boolean {
            val uri = try {
                URI(rawUrl)
            } catch (_: Exception) {
                return false
            }
            val scheme = uri.scheme?.lowercase(Locale.US).orEmpty()
            if (scheme != "https") return false
            val host = uri.host?.lowercase(Locale.US).orEmpty()
            return policy.isHostAllowed(host) || isAllowedOAuthHost(host)
        }

        internal fun extractIntentBrowserFallbackUrl(intentUrl: String): String? {
            val match = Regex("(?:^|;)S\\.browser_fallback_url=([^;]+)", RegexOption.IGNORE_CASE).find(intentUrl)
                ?: return null
            return try {
                val decoded = URLDecoder.decode(match.groupValues[1], "UTF-8").trim()
                decoded.takeIf { it.startsWith("https://", ignoreCase = true) }
            } catch (_: Exception) {
                null
            }
        }

        /**
         * Validates that `rawUrl` is an HTTPS verification/login link strictly belonging to `sourceId`'s
         * authenticated domain (e.g. `bandcamp.com` / `*.bandcamp.com`, or `soundcloud.com` / `*.soundcloud.com`).
         */
        fun isVerificationUrlForSource(
            sourceId: String,
            rawUrl: String?,
            registry: SourceProxyRegistry = SourceProxyRegistry(),
        ): Boolean {
            val policy = registry.get(sourceId) ?: return false
            val uri = registry.parseHttpsUri(rawUrl.orEmpty()) ?: return false
            val host = uri.host?.lowercase(Locale.US).orEmpty()
            return policy.shouldAttachCookie(host)
        }

        /**
         * Scans shared text or clipboard text for a whitelisted Bandcamp/SoundCloud HTTPS verification URL.
         */
        fun extractVerificationLink(
            rawText: String?,
            preferredSourceId: String? = null,
            registry: SourceProxyRegistry = SourceProxyRegistry(),
        ): DetectedVerificationLink? {
            val text = rawText?.trim().orEmpty()
            if (text.isEmpty()) return null
            val candidateOrder = buildList {
                val pref = preferredSourceId?.trim()?.lowercase(Locale.US)
                if (!pref.isNullOrEmpty()) add(pref)
                for (known in listOf("bandcamp", "soundcloud")) {
                    if (known != pref) add(known)
                }
            }
            val matches = URL_EXTRACT_REGEX.findAll(text).map {
                it.value.trimEnd('.', ',', ';', ')', ']', '>', '"', '\'')
            }.toList()
            for (url in matches) {
                for (sourceId in candidateOrder) {
                    if (isVerificationUrlForSource(sourceId, url, registry)) {
                        return DetectedVerificationLink(sourceId = sourceId, url = url)
                    }
                }
            }
            return null
        }

        /** True when `url` is an email-verification / 2FA challenge step where returning from Mail should probe. */
        fun isVerificationStepUrl(sourceId: String, rawUrl: String?): Boolean {
            val lower = rawUrl?.trim()?.lowercase(Locale.US).orEmpty()
            if (lower.isEmpty()) return false
            val keywords = listOf(
                "verify",
                "two_factor",
                "2fa",
                "email_code",
                "check_email",
                "challenge",
                "confirm",
                "magic",
            )
            if (keywords.any { lower.contains(it) }) return true
            return sourceId.equals("bandcamp", ignoreCase = true) && lower.contains("/login")
        }

        /**
         * Decides whether returning to the dialog from background should trigger a gentle WebView reload
         * after CookieManager flush/re-check. Avoids wiping an active login form during brief password-manager switches.
         */
        fun shouldReloadOnResume(sourceId: String, currentUrl: String?, elapsedBackgroundMs: Long): Boolean {
            if (elapsedBackgroundMs < 1500L) return false
            val lower = currentUrl?.trim()?.lowercase(Locale.US).orEmpty()
            if (lower.isEmpty()) return false
            val explicitVerifyKeywords = listOf(
                "verify",
                "two_factor",
                "2fa",
                "email_code",
                "check_email",
                "challenge",
                "confirm",
                "magic",
            )
            if (explicitVerifyKeywords.any { lower.contains(it) }) return true
            // Bandcamp email verification often keeps the URL at /login?from=... after submitting credentials;
            // only auto-reload if the user spent >= 4s away (e.g. opened Mail app).
            return sourceId.equals("bandcamp", ignoreCase = true) &&
                lower.contains("bandcamp.com/login") &&
                elapsedBackgroundMs >= 4000L
        }

        /** Validates that a WebView CookieManager header contains a real, non-placeholder required session cookie. */
        fun isCapturedAuthCookieValid(rawCookie: String?, requiredCookieName: String): Boolean {
            val token = AndroidSourceHttpProxy.extractCookieValue(rawCookie, requiredCookieName) ?: return false
            val trimmed = token.trim()
            if (trimmed.isEmpty() || trimmed == "0" || trimmed.equals("null", ignoreCase = true) || trimmed.equals("undefined", ignoreCase = true)) {
                return false
            }
            return trimmed.length >= 6
        }

        /**
         * Clears prior session auth cookies before a fresh login without nuking SoundCloud's anonymous
         * device/anti-bot cookies (`sc_anonymous_id`, `datadome`) that `web-auth` relies on.
         */
        fun clearAuthSessionCookies(policy: SourceProxyPolicy) {
            if (!policy.sourceId.equals("soundcloud", ignoreCase = true)) {
                clearPolicyCookies(policy)
                return
            }
            val domains = buildList {
                add(policy.loginCookieDomain)
                addAll(policy.additionalCookieDomains)
            }.distinct()
            try {
                val cm = CookieManager.getInstance()
                for (domainUrl in domains) {
                    for (cookieName in SOUNDCLOUD_AUTH_COOKIE_NAMES) {
                        cm.setCookie(domainUrl, "$cookieName=; Max-Age=0; Path=/")
                    }
                }
                cm.flush()
            } catch (_: Exception) {
                // Best-effort auth session cookie cleanup.
            }
        }

        fun clearPolicyCookies(policy: SourceProxyPolicy) {
            clearDomainCookies(policy.loginCookieDomain)
            for (extra in policy.additionalCookieDomains) {
                clearDomainCookies(extra)
            }
        }

        fun clearDomainCookies(domainUrl: String) {
            try {
                val cm = CookieManager.getInstance()
                val existing = cm.getCookie(domainUrl) ?: return
                for (pair in existing.split(';')) {
                    val name = pair.substringBefore('=').trim()
                    if (name.isNotEmpty()) {
                        cm.setCookie(domainUrl, "$name=; Max-Age=0; Path=/")
                    }
                }
                cm.flush()
            } catch (_: Exception) {
                // Best-effort cookie cleanup.
            }
        }
    }
}
