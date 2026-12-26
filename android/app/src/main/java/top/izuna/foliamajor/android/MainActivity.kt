package top.izuna.foliamajor.android

import android.Manifest
import android.content.ComponentCallbacks2
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Color
import android.os.Build
import android.os.Bundle
import android.webkit.WebSettings
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.core.graphics.Insets
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import com.getcapacitor.BridgeActivity
import top.izuna.foliamajor.android.local.AndroidLocalMediaProxy
import top.izuna.foliamajor.android.media.MediaPlaybackService
import top.izuna.foliamajor.android.netease.NeteaseBridge
import top.izuna.foliamajor.android.source.AndroidSourceHttpProxy
import top.izuna.foliamajor.android.source.AndroidSourceSecretStore
import top.izuna.foliamajor.android.source.DetectedVerificationLink
import top.izuna.foliamajor.android.source.SoundCloudOAuthManager
import top.izuna.foliamajor.android.source.SourceWebViewLoginDialog
import java.util.concurrent.atomic.AtomicLong

/**
 * Folia Android MainActivity:
 * - Registers FoliaAndroidPlugin and same-origin Kotlin NeteaseBridge WebView interceptor
 * - Enables edge-to-edge display and true transient-swipe immersive fullscreen mode
 * - Deduplicates safe-area CSS custom property updates to avoid spurious WebView reflows
 * - Configures WebView for uninterrupted audio autoplay and strict HTTPS mixed-content blocking
 * - Routes hardware/gesture Back presses into Folia JS with safe moveTaskToBack fallback
 */
class MainActivity : BridgeActivity() {

    companion object {
        internal const val REQUEST_CODE_POST_NOTIFICATIONS = 4102

        internal fun shouldRepostNotificationOnPermissionChange(
            previouslyGranted: Boolean,
            currentlyGranted: Boolean,
        ): Boolean = !previouslyGranted && currentlyGranted
    }

    private val systemBarsTracker = SystemBarsStateTracker()

    val currentSystemBarsState: SystemBarsState
        get() = systemBarsTracker.snapshot()

    val currentSafeInsetsDp: SafeInsetsDp
        get() = systemBarsTracker.snapshot().insets

    @Volatile
    var immersiveRequested: Boolean = false
        private set

    val lightSystemBarsRequested: Boolean
        get() = systemBarsTracker.isLightSystemBars()

    private val httpScopeTag = Any()
    private val neteaseBridge = NeteaseBridge(
        httpClient = FoliaHttpClients.neteaseClient(),
        requestTag = httpScopeTag,
    )
    private val coverSourceProxy: AndroidSourceHttpProxy by lazy {
        AndroidSourceHttpProxy(
            secretStore = AndroidSourceSecretStore.create(applicationContext),
            baseClient = FoliaHttpClients.sourceApiClient(),
            coverClient = FoliaHttpClients.coverClient(applicationContext),
            requestTag = httpScopeTag,
        )
    }
    private val localMediaProxy: AndroidLocalMediaProxy by lazy {
        AndroidLocalMediaProxy.create(applicationContext)
    }
    private val intentState = MainActivityIntentState()
    private var notificationPermissionRequested = false
    private var lastNotificationPermissionGranted = false
    private var pendingVerificationLink: DetectedVerificationLink? = null
    private var pendingOAuthCallbackUrl: String? = null
    private var pendingSharedContent: SharedContentPayload? = null
    private var webViewPageLoaded: Boolean = false
    private val shareContentSeq = AtomicLong(0L)

    override fun onCreate(savedInstanceState: Bundle?) {
        registerPlugin(FoliaAndroidPlugin::class.java)
        super.onCreate(savedInstanceState)

        intentState.restoreFromBundle(savedInstanceState)
        immersiveRequested = intentState.immersiveRequested
        notificationPermissionRequested = intentState.notificationPermissionRequested
        lastNotificationPermissionGranted = hasNotificationPermission()
        systemBarsTracker.setLightSystemBars(intentState.lightSystemBarsRequested)

        configureEdgeToEdge()
        configureWebView()
        installBackHandler()
        handleIncomingOAuthRedirect(intent)
        handleIncomingShareIntent(intent)
    }

    override fun onSaveInstanceState(outState: Bundle) {
        intentState.immersiveRequested = immersiveRequested
        intentState.lightSystemBarsRequested = lightSystemBarsRequested
        intentState.notificationPermissionRequested = notificationPermissionRequested
        intentState.saveToBundle(outState)
        super.onSaveInstanceState(outState)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleIncomingOAuthRedirect(intent)
        handleIncomingShareIntent(intent)
    }

    private fun clearConsumedIntent() {
        setIntent(Intent(this, MainActivity::class.java).apply {
            action = Intent.ACTION_MAIN
        })
    }

    private fun isLaunchedFromHistory(incoming: Intent?): Boolean =
        incoming != null && (incoming.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0

    private fun handleIncomingOAuthRedirect(incoming: Intent?) {
        if (incoming == null || incoming.action != Intent.ACTION_VIEW || isLaunchedFromHistory(incoming)) return
        val rawUrl = incoming.data?.toString()?.trim().orEmpty()
        if (rawUrl.isEmpty()) return
        if (!SoundCloudOAuthManager.isCallbackUrl(rawUrl, BuildConfig.SOUNDCLOUD_OAUTH_REDIRECT_URI)) {
            return
        }
        if (!intentState.markConsumedIfNew(MainActivityIntentState.KIND_OAUTH_REDIRECT, rawUrl)) {
            clearConsumedIntent()
            return
        }
        clearConsumedIntent()
        val plugin = FoliaAndroidPlugin.activeInstance
        if (plugin != null) {
            plugin.handleIncomingSoundCloudOAuthCallback(rawUrl)
        } else {
            pendingOAuthCallbackUrl = rawUrl
        }
    }

    internal fun consumePendingOAuthCallbackUrl(): String? {
        val url = pendingOAuthCallbackUrl
        pendingOAuthCallbackUrl = null
        return url
    }

    private fun handleIncomingShareIntent(incoming: Intent?) {
        if (incoming == null) return
        val sharedText = incoming.getStringExtra(Intent.EXTRA_TEXT)
            ?: incoming.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString()
        val sharedSubject = incoming.getStringExtra(Intent.EXTRA_SUBJECT)
            ?: incoming.getCharSequenceExtra(Intent.EXTRA_SUBJECT)?.toString()
        val input = IncomingShareInput(
            action = incoming.action,
            mimeType = incoming.type,
            flags = incoming.flags,
            extraText = sharedText,
            extraSubject = sharedSubject,
        )
        when (val outcome = IncomingShareIntentResolver.dispatch(
            input = input,
            intentState = intentState,
            nextSeq = { shareContentSeq.incrementAndGet() },
        )) {
            IncomingShareDispatchOutcome.Ignored -> return
            IncomingShareDispatchOutcome.Duplicate -> {
                clearConsumedIntent()
                return
            }
            is IncomingShareDispatchOutcome.DeliverVerificationLink -> {
                clearConsumedIntent()
                val plugin = FoliaAndroidPlugin.activeInstance
                if (plugin != null) {
                    plugin.handleIncomingVerificationLink(outcome.detected)
                } else {
                    pendingVerificationLink = outcome.detected
                }
            }
            is IncomingShareDispatchOutcome.DeliverSharedContent -> {
                clearConsumedIntent()
                pendingSharedContent = outcome.payload
                if (webViewPageLoaded) {
                    flushPendingSharedContentToWebView()
                }
            }
        }
    }

    private fun flushPendingSharedContentToWebView() {
        val payload = pendingSharedContent ?: return
        val webView = bridge?.webView ?: return
        pendingSharedContent = null
        val js = IncomingShareIntentResolver.buildWebDispatchScript(payload)
        webView.post { webView.evaluateJavascript(js, null) }
    }

    internal fun consumePendingVerificationLink(): DetectedVerificationLink? {
        val link = pendingVerificationLink
        pendingVerificationLink = null
        return link
    }

    @Suppress("DEPRECATION")
    private fun configureEdgeToEdge() {
        WindowCompat.setDecorFitsSystemWindows(window, false)
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.VANILLA_ICE_CREAM) {
            window.statusBarColor = Color.TRANSPARENT
            window.navigationBarColor = Color.TRANSPARENT
        }
        WindowInsetsControllerCompat(window, window.decorView).apply {
            systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            isAppearanceLightStatusBars = lightSystemBarsRequested
            isAppearanceLightNavigationBars = lightSystemBarsRequested
        }

        val root = window.decorView
        ViewCompat.setOnApplyWindowInsetsListener(root) { view, windowInsets ->
            val immersive = immersiveRequested
            // Keep decorView free of system-bar padding (which would stack on top of CSS
            // --folia-safe-* and shift bottom touch hitboxes up by 32-56dp) while still respecting
            // active IME height for text inputs.
            val imeVisible = windowInsets.isVisible(WindowInsetsCompat.Type.ime())
            val imeBottom = if (imeVisible) {
                windowInsets.getInsets(WindowInsetsCompat.Type.ime()).bottom
            } else {
                0
            }
            if (
                view.paddingLeft != 0 ||
                view.paddingTop != 0 ||
                view.paddingRight != 0 ||
                view.paddingBottom != imeBottom
            ) {
                view.setPadding(0, 0, 0, imeBottom)
            }
            // While immersive playback is active, keep only physical cutout insets so transient
            // swipe-revealed bars never trigger a full-page WebView reflow.
            val insetMask = if (immersive) {
                WindowInsetsCompat.Type.displayCutout()
            } else {
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
            }
            val activeInsets = windowInsets.getInsets(insetMask)
            // When the IME is visible, decorView bottom padding already covers the keyboard and
            // navigation bar, so zero the forwarded bottom safe inset to prevent duplicate gaps.
            val forwardedInsets = if (imeVisible && activeInsets.bottom != 0) {
                Insets.of(activeInsets.left, activeInsets.top, activeInsets.right, 0)
            } else {
                activeInsets
            }
            val statusBarVisible = windowInsets.isVisible(WindowInsetsCompat.Type.statusBars())
            val navigationBarVisible = windowInsets.isVisible(WindowInsetsCompat.Type.navigationBars())
            val next = SystemBarsState.fromPixels(
                topPx = activeInsets.top,
                rightPx = activeInsets.right,
                bottomPx = activeInsets.bottom,
                leftPx = activeInsets.left,
                density = resources.displayMetrics.density,
                immersive = immersive,
                statusBarVisible = statusBarVisible,
                navigationBarVisible = navigationBarVisible,
                imeVisible = imeVisible,
            )
            if (systemBarsTracker.update(next)) {
                dispatchSystemBarsState(next)
            }
            // Forward synchronized system-bar/cutout insets to WebView so env(safe-area-inset-*)
            // matches --android-safe-* in both normal and immersive modes without extra padding.
            val passthroughInsets = WindowInsetsCompat.Builder(windowInsets)
                .setInsets(
                    WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout(),
                    forwardedInsets,
                )
                .build()
            ViewCompat.onApplyWindowInsets(view, passthroughInsets)
        }
        ViewCompat.requestApplyInsets(root)
    }

    /**
     * Toggles true Android immersive fullscreen mode by hiding or restoring both
     * status and navigation bars with transient swipe reveal behavior.
     */
    fun setImmersiveMode(enabled: Boolean, onApplied: ((SystemBarsState) -> Unit)? = null) {
        immersiveRequested = enabled
        runOnUiThread {
            applyImmersiveToWindow(enabled)
            val root = window.decorView
            val rootInsets = ViewCompat.getRootWindowInsets(root)
            val next = if (rootInsets != null) {
                val insetMask = if (enabled) {
                    WindowInsetsCompat.Type.displayCutout()
                } else {
                    WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
                }
                val activeInsets = rootInsets.getInsets(insetMask)
                val imeVisible = rootInsets.isVisible(WindowInsetsCompat.Type.ime())
                SystemBarsState.fromPixels(
                    topPx = activeInsets.top,
                    rightPx = activeInsets.right,
                    bottomPx = activeInsets.bottom,
                    leftPx = activeInsets.left,
                    density = resources.displayMetrics.density,
                    immersive = enabled,
                    statusBarVisible = !enabled && rootInsets.isVisible(WindowInsetsCompat.Type.statusBars()),
                    navigationBarVisible = !enabled && rootInsets.isVisible(WindowInsetsCompat.Type.navigationBars()),
                    imeVisible = imeVisible,
                )
            } else {
                currentSystemBarsState.copy(
                    insets = if (enabled) SafeInsetsDp(0, 0, 0, 0) else currentSystemBarsState.insets,
                    immersive = enabled,
                    statusBarVisible = !enabled,
                    navigationBarVisible = !enabled,
                )
            }
            if (systemBarsTracker.update(next)) {
                dispatchSystemBarsState(next)
            }
            ViewCompat.requestApplyInsets(root)
            onApplied?.invoke(systemBarsTracker.snapshot())
        }
    }

    /**
     * Updates and persists the desired system bar icon polarity (light bar = dark icons),
     * so rotations, window focus changes, and immersive toggles never revert daylight icons back to white.
     */
    fun setSystemBarAppearance(light: Boolean) {
        systemBarsTracker.setLightSystemBars(light)
        runOnUiThread {
            applySystemBarAppearanceToWindow(light)
        }
    }

    private fun applySystemBarAppearanceToWindow(light: Boolean = lightSystemBarsRequested) {
        val controller = WindowInsetsControllerCompat(window, window.decorView)
        controller.isAppearanceLightStatusBars = light
        controller.isAppearanceLightNavigationBars = light
    }

    private fun applyImmersiveToWindow(enabled: Boolean) {
        val controller = WindowInsetsControllerCompat(window, window.decorView)
        controller.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        val systemBarTypes = WindowInsetsCompat.Type.statusBars() or WindowInsetsCompat.Type.navigationBars()
        if (enabled) {
            controller.hide(systemBarTypes)
        } else {
            controller.show(systemBarTypes)
        }
        controller.isAppearanceLightStatusBars = lightSystemBarsRequested
        controller.isAppearanceLightNavigationBars = lightSystemBarsRequested
    }

    private fun dispatchSystemBarsState(state: SystemBarsState) {
        pushSystemBarsStateToWebView(state)
        FoliaAndroidPlugin.activeInstance?.emitSafeAreaInsets(state)
    }

    private fun pushSystemBarsStateToWebView(state: SystemBarsState) {
        val webView = bridge?.webView ?: return
        val js = SystemBarsState.buildWebSyncScript(state)
        webView.post { webView.evaluateJavascript(js, null) }
    }

    private fun configureWebView() {
        val webView = bridge?.webView ?: return
        webView.setBackgroundColor(Color.parseColor("#09090b"))
        webView.overScrollMode = android.view.View.OVER_SCROLL_NEVER
        webView.settings.apply {
            mediaPlaybackRequiresUserGesture = false
            domStorageEnabled = true
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            setSupportZoom(false)
            builtInZoomControls = false
            displayZoomControls = false
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            // Keep the sandboxed WebView renderer bound at IMPORTANT priority even when the
            // Activity is hidden in the background so Android's Cached Apps Freezer / OEM memory
            // managers do not suspend Chromium's <audio> pipeline, AudioContext, or media controls.
            webView.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false)
        }
        bridge.webViewClient = FoliaBridgeWebViewClient(bridge, neteaseBridge, coverSourceProxy, localMediaProxy) {
            webViewPageLoaded = true
            systemBarsTracker.markPageReloaded()
            systemBarsTracker.consumePendingSync()?.let { pushSystemBarsStateToWebView(it) }
            flushPendingSharedContentToWebView()
        }
    }

    private fun installBackHandler() {
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                val webView = bridge?.webView
                if (webView == null) {
                    moveTaskToBack(true)
                    return
                }
                val js = """
                    (function(){
                        var ev = new CustomEvent('folia-android-back', { cancelable: true });
                        window.dispatchEvent(ev);
                        return ev.defaultPrevented ? 'handled' : 'unhandled';
                    })();
                """.trimIndent()
                webView.evaluateJavascript(js) { raw ->
                    val handled = raw != null && raw.contains("handled") && !raw.contains("unhandled")
                    if (!handled) {
                        moveTaskToBack(true)
                    }
                }
            }
        })
    }

    private fun hasNotificationPermission(): Boolean {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU) {
            return true
        }
        return ContextCompat.checkSelfPermission(
            this,
            Manifest.permission.POST_NOTIFICATIONS,
        ) == PackageManager.PERMISSION_GRANTED
    }

    fun ensureNotificationPermissionIfNeeded() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.TIRAMISU || notificationPermissionRequested) {
            return
        }
        val granted = hasNotificationPermission()
        lastNotificationPermissionGranted = granted
        if (!granted) {
            notificationPermissionRequested = true
            runOnUiThread {
                ActivityCompat.requestPermissions(
                    this,
                    arrayOf(Manifest.permission.POST_NOTIFICATIONS),
                    REQUEST_CODE_POST_NOTIFICATIONS,
                )
            }
        }
    }

    @Suppress("DEPRECATION")
    override fun onRequestPermissionsResult(
        requestCode: Int,
        permissions: Array<out String>,
        grantResults: IntArray,
    ) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults)
        if (requestCode == REQUEST_CODE_POST_NOTIFICATIONS) {
            val granted = grantResults.isNotEmpty() && grantResults[0] == PackageManager.PERMISSION_GRANTED
            lastNotificationPermissionGranted = granted
            if (granted) {
                MediaPlaybackService.repostNotificationAfterPermissionGrant()
            }
        }
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        val reapply = Runnable {
            if (immersiveRequested) {
                applyImmersiveToWindow(true)
            } else {
                applySystemBarAppearanceToWindow()
            }
            ViewCompat.requestApplyInsets(window.decorView)
        }
        reapply.run()
        window.decorView.post(reapply)
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) {
            if (immersiveRequested) {
                applyImmersiveToWindow(true)
            } else {
                applySystemBarAppearanceToWindow()
            }
        }
    }

    override fun onResume() {
        super.onResume()
        applySystemBarAppearanceToWindow()
        val notificationPermissionGranted = hasNotificationPermission()
        if (shouldRepostNotificationOnPermissionChange(lastNotificationPermissionGranted, notificationPermissionGranted)) {
            MediaPlaybackService.repostNotificationAfterPermissionGrant()
        }
        lastNotificationPermissionGranted = notificationPermissionGranted
        if (!isFinishing && !isDestroyed) {
            val activeLoginDialog = SourceWebViewLoginDialog.activeDialog
            if (activeLoginDialog != null && activeLoginDialog.isAttachedTo(this)) {
                activeLoginDialog.onHostResumed()
            }
        }
        val pendingOAuth = consumePendingOAuthCallbackUrl()
        if (pendingOAuth != null) {
            FoliaAndroidPlugin.activeInstance?.handleIncomingSoundCloudOAuthCallback(pendingOAuth)
        } else {
            FoliaAndroidPlugin.activeInstance?.onHostResumed()
        }
        val pending = consumePendingVerificationLink()
        if (pending != null) {
            FoliaAndroidPlugin.activeInstance?.handleIncomingVerificationLink(pending)
        }
        if (webViewPageLoaded) {
            flushPendingSharedContentToWebView()
        }
    }

    override fun onStart() {
        super.onStart()
        bridge?.webView?.resumeTimers()
        FoliaAndroidPlugin.activeInstance?.emitBackgroundState(false)
        if (immersiveRequested) {
            applyImmersiveToWindow(true)
        } else {
            applySystemBarAppearanceToWindow()
        }
        systemBarsTracker.consumePendingSync()?.let { pushSystemBarsStateToWebView(it) }
    }

    override fun onStop() {
        MediaPlaybackService.ensureForegroundForBackground()
        FoliaAndroidPlugin.activeInstance?.emitBackgroundState(true)
        super.onStop()
    }

    override fun onTrimMemory(level: Int) {
        super.onTrimMemory(level)
        if (level >= ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW) {
            FoliaHttpClients.dispatcher.executorService.execute {
                FoliaHttpClients.evictIdleConnections()
            }
        }
    }

    override fun onDestroy() {
        FoliaHttpClients.cancelByTag(httpScopeTag)
        neteaseBridge.close()
        SourceWebViewLoginDialog.dismissForHost(this)
        super.onDestroy()
    }
}
