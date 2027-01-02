package top.izuna.foliamajor.android

import android.Manifest
import android.app.SearchManager
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.Rect
import android.graphics.drawable.ColorDrawable
import android.media.AudioManager
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.MediaStore
import android.util.Log
import android.webkit.WebSettings
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.core.content.IntentCompat
import androidx.core.graphics.Insets
import androidx.core.net.toUri
import androidx.core.splashscreen.SplashScreen.Companion.installSplashScreen
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.webkit.WebSettingsCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import com.getcapacitor.BridgeActivity
import top.izuna.foliamajor.android.local.AndroidLocalCoverStore
import top.izuna.foliamajor.android.local.AndroidLocalMediaProxy
import top.izuna.foliamajor.android.local.ExternalAudioStagingStore
import top.izuna.foliamajor.android.media.MediaPlaybackService
import top.izuna.foliamajor.android.netease.NeteaseBridge
import top.izuna.foliamajor.android.source.AndroidSourceHttpProxy
import top.izuna.foliamajor.android.source.AndroidSourceSecretStore
import top.izuna.foliamajor.android.source.DetectedVerificationLink
import top.izuna.foliamajor.android.source.SourceWebViewLoginDialog
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

internal enum class WebViewDarkeningGuardAction {
    DISABLE_ALGORITHMIC_DARKENING,
    DISABLE_LEGACY_FORCE_DARK,
    NONE,
}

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
        internal const val TAG = "FoliaMainActivity"
        internal const val REQUEST_CODE_POST_NOTIFICATIONS = 4102

        internal fun shouldRepostNotificationOnPermissionChange(
            previouslyGranted: Boolean,
            currentlyGranted: Boolean,
        ): Boolean = !previouslyGranted && currentlyGranted

        internal fun shouldRepostNotificationOnAvailabilityChange(
            previouslyUsable: Boolean,
            currentlyUsable: Boolean,
        ): Boolean = AndroidSystemHealthEvaluator.shouldRepostNotificationOnAvailabilityRecovery(
            previouslyUsable = previouslyUsable,
            currentlyUsable = currentlyUsable,
        )

        internal fun resolveWebViewDarkeningGuardAction(
            isAlgorithmicDarkeningSupported: Boolean,
            isLegacyForceDarkSupported: Boolean,
        ): WebViewDarkeningGuardAction = when {
            isAlgorithmicDarkeningSupported -> WebViewDarkeningGuardAction.DISABLE_ALGORITHMIC_DARKENING
            isLegacyForceDarkSupported -> WebViewDarkeningGuardAction.DISABLE_LEGACY_FORCE_DARK
            else -> WebViewDarkeningGuardAction.NONE
        }
    }

    private val systemBarsTracker = SystemBarsStateTracker()
    private var foldablePostureDelegate: MainActivityFoldablePostureDelegate? = null
    private var themeHostDelegate: MainActivityThemeHostDelegate? = null
    private var networkHostDelegate: MainActivityNetworkHostDelegate? = null

    val currentSystemBarsState: SystemBarsState
        get() = systemBarsTracker.snapshot()

    val currentFoldablePostureState: FoldablePostureState
        get() = requireFoldablePostureDelegate().currentState()

    val currentSafeInsetsDp: SafeInsetsDp
        get() = systemBarsTracker.snapshot().insets

    @Volatile
    var immersiveRequested: Boolean = false
        private set

    @Volatile
    var isRestoredFromSavedState: Boolean = false
        private set

    val lightSystemBarsRequested: Boolean
        get() = systemBarsTracker.isLightSystemBars()

    internal fun getLaunchContextSnapshot(): AndroidLaunchContextSnapshot = AndroidLaunchContextSnapshot(
        restoredFromSavedState = isRestoredFromSavedState,
        immersiveRequested = immersiveRequested,
        lightSystemBarsRequested = lightSystemBarsRequested,
    )

    private val httpScopeTag = Any()
    internal val neteaseBridge = NeteaseBridge(
        httpClient = FoliaHttpClients.neteaseClient(),
        requestTag = httpScopeTag,
    )
    private val networkTracker = NetworkTransitionTracker()

    val currentNetworkSnapshot: NetworkSnapshot
        get() = networkTracker.current()

    private val appInForeground = AtomicBoolean(false)

    private val coverSourceProxyInitialized = AtomicBoolean(false)
    private val coverSourceProxy: AndroidSourceHttpProxy by lazy {
        coverSourceProxyInitialized.set(true)
        AndroidSourceHttpProxy(
            secretStore = AndroidSourceSecretStore.create(applicationContext),
            baseClient = FoliaHttpClients.sourceApiClient(),
            coverClient = FoliaHttpClients.coverClient(applicationContext),
            requestTag = httpScopeTag,
            isNetworkOnline = { currentNetworkSnapshot.connected },
            isDataSaverEnabled = { currentNetworkSnapshot.dataSaver },
            isAppInForeground = { appInForeground.get() },
            currentNetworkHandleProvider = { currentNetworkSnapshot.networkHandle },
        )
    }
    private val externalAudioStagingStore: ExternalAudioStagingStore by lazy {
        ExternalAudioStagingStore.create(applicationContext)
    }
    private val localMediaProxy: AndroidLocalMediaProxy by lazy {
        AndroidLocalMediaProxy.create(applicationContext, externalAudioStagingStore)
    }
    private val localCoverStoreInitialized = AtomicBoolean(false)
    private val localCoverStore: AndroidLocalCoverStore by lazy {
        localCoverStoreInitialized.set(true)
        AndroidLocalCoverStore.create(applicationContext)
    }
    private val externalAudioStagingExecutor: ThreadPoolExecutor = FoliaAndroidPlugin.createBoundedExecutor(
        namePrefix = "folia-external-audio",
        corePoolSize = 1,
        maxPoolSize = 2,
        queueCapacity = 16,
    )
    private val intentState = MainActivityIntentState()
    private val pendingHandoff = MainActivityPendingHandoffCoordinator(intentState)
    private val backInterceptionController = BackInterceptionStateController()
    private val gestureExclusionTracker = SystemGestureExclusionTracker()
    private var backPressedCallback: OnBackPressedCallback? = null
    private var notificationPermissionRequested = false
    private var lastNotificationPermissionGranted = false
    private var lastNotificationsUsable = false
    internal var webViewPageLoaded: Boolean = false
    internal val splashHoldController = SplashScreenHoldController()
    private val shareContentSeq = AtomicLong(0L)
    internal var sdkIntProvider: SdkIntProvider = DEFAULT_SDK_INT_PROVIDER
    internal var legacySystemBarColorSetter: ((Int, Int) -> Unit)? = null
    internal var contrastEnforcementDisabler: (() -> Unit)? = null
    internal var notificationPermissionChecker: (() -> Boolean)? = null
    internal var notificationAvailabilityChecker: (() -> Boolean)? = null
    internal var notificationRepostHandler: (() -> Unit)? = null
    internal var notificationPermissionRequester: ((Array<String>, Int) -> Unit)? = null
    internal var backCallbackEnabledSetter: ((Boolean) -> Unit)? = null
    internal var gestureExclusionRectsApplier: ((List<Rect>) -> Unit)? = null
    internal var gestureExclusionResyncDispatcher: (() -> Unit)? = null
    internal var globalSystemUiModeProvider: (() -> Int?)? = null
    internal var mainLogDebug: ((tag: String, message: String, error: Throwable) -> Unit)? = null

    val isBackInterceptionEnabled: Boolean
        get() = backInterceptionController.isEnabled

    private fun logMainDebug(message: String, error: Throwable) {
        mainLogDebug?.invoke(TAG, message, error) ?: Log.d(TAG, message, error)
    }

    private fun safeSdkInt(): Int =
        (sdkIntProvider as SdkIntProvider?)?.invoke() ?: DEFAULT_SDK_INT_PROVIDER()

    private fun requireThemeHostDelegate(): MainActivityThemeHostDelegate =
        themeHostDelegate ?: MainActivityThemeHostDelegate.createForHost(
            activity = this,
            sdkIntProvider = ::safeSdkInt,
            webViewProvider = { bridge?.webView },
            onLightSystemBarsChanged = { systemBarsTracker.setThemeDefaultLightSystemBars(it) },
            onApplyWindowAppearance = ::applySystemBarAppearanceToWindow,
            onNotifyActiveLoginDialog = { notifyActiveLoginDialogOfHostConfigChange(resources.configuration, isInMultiWindowMode) },
            hasExplicitSystemBarPolarity = { systemBarsTracker.hasExplicitLightSystemBars() },
        ).also { themeHostDelegate = it }

    private fun requireFoldablePostureDelegate(): MainActivityFoldablePostureDelegate =
        foldablePostureDelegate ?: MainActivityFoldablePostureDelegate.createForHost(this) {
            bridge?.webView
        }.also { foldablePostureDelegate = it }

    private fun requireNetworkHostDelegate(): MainActivityNetworkHostDelegate =
        networkHostDelegate ?: MainActivityNetworkHostDelegate.createForHost(
            context = this,
            networkTracker = networkTracker,
            sdkIntProvider = ::safeSdkInt,
            isCoverSourceProxyInitialized = { coverSourceProxyInitialized.get() },
            onAbortCoverStreams = { handle, dispatcher -> coverSourceProxy.onNetworkTransition(handle, dispatcher) },
        ).also { networkHostDelegate = it }

    override fun onCreate(savedInstanceState: Bundle?) {
        val initialThemeSnapshot = requireThemeHostDelegate().initializeOnCreate()
        val splashScreen = installSplashScreen()
        splashHoldController.markStarted()
        splashScreen.setKeepOnScreenCondition { splashHoldController.shouldKeepOnScreen() }
        registerPlugin(FoliaAndroidPlugin::class.java)
        super.onCreate(savedInstanceState)

        // Ensure hardware volume keys always adjust media volume before audio playback begins.
        volumeControlStream = AudioManager.STREAM_MUSIC

        isRestoredFromSavedState = savedInstanceState != null
        intentState.restoreFromBundle(savedInstanceState)
        immersiveRequested = intentState.immersiveRequested
        notificationPermissionRequested = intentState.notificationPermissionRequested
        val initialPermissionGranted = hasNotificationPermission()
        lastNotificationPermissionGranted = initialPermissionGranted
        lastNotificationsUsable = areNotificationsUsable(runtimePermissionGranted = initialPermissionGranted)
        val initialLightBars = SystemThemeStateTracker.resolveInitialLightSystemBars(
            isRestoredFromSavedState = isRestoredFromSavedState,
            initialThemeSnapshot = initialThemeSnapshot,
            savedLightSystemBarsRequested = intentState.lightSystemBarsRequested,
            savedThemeModeWireValue = intentState.savedThemeModeWireValue,
            savedSystemIsDaylight = intentState.savedSystemIsDaylight,
        )
        systemBarsTracker.setThemeDefaultLightSystemBars(initialLightBars)

        configureEdgeToEdge()
        configureWebView()
        installBackHandler()
        val networkDelegate = requireNetworkHostDelegate()
        networkDelegate.registerNetworkCallback()
        networkDelegate.registerDataSaverReceiver()
        handleIncomingIntent(intent, isRestoredFromSavedState = isRestoredFromSavedState)
    }

    override fun onSaveInstanceState(outState: Bundle) {
        val currentThemeSnapshot = requireThemeHostDelegate().snapshot()
        intentState.immersiveRequested = immersiveRequested
        intentState.lightSystemBarsRequested = lightSystemBarsRequested
        intentState.savedThemeModeWireValue = currentThemeSnapshot.mode.wireValue
        intentState.savedSystemIsDaylight = currentThemeSnapshot.systemIsDaylight
        intentState.notificationPermissionRequested = notificationPermissionRequested
        intentState.saveToBundle(outState)
        super.onSaveInstanceState(outState)
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleIncomingIntent(intent, isRestoredFromSavedState = false)
    }

    private fun clearConsumedIntent() {
        setIntent(Intent(this, MainActivity::class.java).apply {
            action = Intent.ACTION_MAIN
        })
    }

    private fun handleIncomingIntent(incoming: Intent?, isRestoredFromSavedState: Boolean = false) {
        if (incoming == null) return
        if ((incoming.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0) {
            return
        }
        if (isRestoredFromSavedState) {
            // Activity is being recreated from savedInstanceState; do not re-consume an
            // un-cleared launch Intent from ActivityRecord, and sanitize it to ACTION_MAIN.
            clearConsumedIntent()
            return
        }

        val action = incoming.action?.trim().orEmpty()
        val extractedAudio = extractExternalAudioCandidateIntent(incoming, action)
        if (extractedAudio != null) {
            handleIncomingExternalAudioIntent(
                action = action,
                mimeType = extractedAudio.first.resolvedMimeType,
                candidateUris = extractedAudio.first.candidateUris,
                uriByRaw = extractedAudio.second,
            )
            return
        }

        val sharedText = incoming.getStringExtra(Intent.EXTRA_TEXT)
            ?: incoming.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString()
        val sharedSubject = incoming.getStringExtra(Intent.EXTRA_SUBJECT)
            ?: incoming.getCharSequenceExtra(Intent.EXTRA_SUBJECT)?.toString()
        val hasColdStartResumeExtra = incoming.hasExtra(MediaPlaybackService.EXTRA_COLD_START_RESUME_MEDIA_ID) ||
            incoming.hasExtra(MediaPlaybackService.EXTRA_COLD_START_RESUME_QUERY)
        val coldStartResumeMediaId = incoming.getStringExtra(MediaPlaybackService.EXTRA_COLD_START_RESUME_MEDIA_ID)
        val coldStartResumeQuery = incoming.getStringExtra(MediaPlaybackService.EXTRA_COLD_START_RESUME_QUERY)
        val searchQuery = incoming.getStringExtra(SearchManager.QUERY)
        val mediaFocus = incoming.getStringExtra(MediaStore.EXTRA_MEDIA_FOCUS)
        val mediaTitle = incoming.getStringExtra(MediaStore.EXTRA_MEDIA_TITLE)
        val mediaArtist = incoming.getStringExtra(MediaStore.EXTRA_MEDIA_ARTIST)
        val mediaAlbum = incoming.getStringExtra(MediaStore.EXTRA_MEDIA_ALBUM)
        val dataUri = incoming.data
        val input = IncomingIntentInput(
            action = incoming.action,
            dataUri = dataUri?.toString(),
            mimeType = incoming.type,
            flags = incoming.flags,
            extraText = sharedText,
            extraSubject = sharedSubject,
            expectedOAuthRedirectUri = BuildConfig.SOUNDCLOUD_OAUTH_REDIRECT_URI,
            coldStartResumeMediaId = coldStartResumeMediaId,
            coldStartResumeQuery = coldStartResumeQuery,
            hasColdStartResumeExtra = hasColdStartResumeExtra,
            searchQuery = searchQuery,
            mediaFocus = mediaFocus,
            mediaTitle = mediaTitle,
            mediaArtist = mediaArtist,
            mediaAlbum = mediaAlbum,
        )
        val plugin = FoliaAndroidPlugin.activeInstance
        pendingHandoff.handleIncomingIntent(
            input = input,
            isPluginReady = plugin != null,
            isWebViewLoaded = webViewPageLoaded && bridge?.webView != null,
            isRestoredFromSavedState = isRestoredFromSavedState,
            nextSeq = { shareContentSeq.incrementAndGet() },
            onClearConsumedIntent = ::clearConsumedIntent,
            onDeliverOAuthImmediately = { rawUrl ->
                plugin?.handleIncomingSoundCloudOAuthCallback(rawUrl)
            },
            onDeliverVerificationImmediately = { detected ->
                plugin?.handleIncomingVerificationLink(detected)
            },
            onAuthorizeExternalAudioUri = { uri ->
                localMediaProxy.isAuthorizedExternalAudioUri(uri)
            },
            onDeliverExternalIntentImmediately = ::dispatchExternalIntentToWebView,
            onDeliverColdStartMediaResumeRequestImmediately = { resume ->
                plugin?.handleColdStartMediaResume(resume)
            },
        )
    }

    private fun extractExternalAudioCandidateIntent(
        incoming: Intent,
        action: String,
    ): Pair<ExtractedExternalAudioIntent, Map<String, Uri>>? {
        val uriByRaw = LinkedHashMap<String, Uri>()
        fun toCandidate(uri: Uri): ExternalAudioUriCandidate {
            val raw = uri.toString()
            uriByRaw.putIfAbsent(raw, uri)
            return ExternalAudioUriCandidate(
                rawUri = raw,
                scheme = uri.scheme,
                lastPathSegment = uri.lastPathSegment,
            )
        }

        val dataCandidate = incoming.data?.let(::toCandidate)
        val streamCandidates = when (action) {
            Intent.ACTION_SEND -> listOfNotNull(
                IntentCompat.getParcelableExtra(incoming, Intent.EXTRA_STREAM, Uri::class.java)?.let(::toCandidate),
            )
            Intent.ACTION_SEND_MULTIPLE -> IntentCompat
                .getParcelableArrayListExtra(incoming, Intent.EXTRA_STREAM, Uri::class.java)
                ?.mapNotNull { uri -> uri?.let(::toCandidate) }
                .orEmpty()
            else -> emptyList()
        }
        val clipCandidates = buildList {
            incoming.clipData?.let { clip ->
                for (i in 0 until clip.itemCount) {
                    clip.getItemAt(i)?.uri?.let { add(toCandidate(it)) }
                }
            }
        }
        val extracted = MainActivityExternalAudioCoordinator.extractCandidateIntent(
            input = ExternalAudioIntentExtractInput(
                action = action,
                mimeType = incoming.type,
                dataUri = dataCandidate,
                streamUris = streamCandidates,
                clipDataUris = clipCandidates,
            ),
            mimeTypeResolver = { rawUri ->
                val uri = uriByRaw[rawUri] ?: return@extractCandidateIntent null
                resolveExternalAudioMimeType(uri)
            },
            logger = AndroidNativeLogger("ExternalAudioCoordinator"),
        ) ?: return null
        return extracted to uriByRaw
    }

    internal fun resolveExternalAudioMimeType(
        uri: Uri,
        mimeTypeGetter: (Uri) -> String? = { contentResolver.getType(it) },
    ): String? = try {
        mimeTypeGetter(uri)
    } catch (e: SecurityException) {
        logMainDebug(
            "[extractExternalAudioCandidateIntent] Missing read permission while resolving external audio MIME type",
            e,
        )
        null
    } catch (e: IllegalArgumentException) {
        logMainDebug(
            "[extractExternalAudioCandidateIntent] Invalid URI while resolving external audio MIME type",
            e,
        )
        null
    }

    private fun handleIncomingExternalAudioIntent(
        action: String,
        mimeType: String?,
        candidateUris: List<String>,
        uriByRaw: Map<String, Uri>,
    ) {
        val appContext = applicationContext
        MainActivityExternalAudioCoordinator.handleIncomingExternalAudio(
            action = action,
            mimeType = mimeType,
            candidateUris = candidateUris,
            nextSeq = { shareContentSeq.incrementAndGet() },
            onClearConsumedIntent = ::clearConsumedIntent,
            activeProtectedIdsProvider = { FoliaAndroidPlugin.activeExternalAudioIdsSnapshot() },
            activePlayingIdProvider = { FoliaAndroidPlugin.activePlayingExternalAudioIdSnapshot() },
            stageUri = { rawUri, fallbackMimeType, hardProtectedIds, softProtectedIds, softProtectedPlayingIds ->
                val uri = uriByRaw[rawUri] ?: rawUri.toUri()
                externalAudioStagingStore.stageContentUri(
                    context = appContext,
                    uri = uri,
                    fallbackMimeType = fallbackMimeType,
                    protectedIds = hardProtectedIds,
                    softProtectedIds = softProtectedIds,
                    softProtectedPlayingIds = softProtectedPlayingIds,
                )
            },
            isStagedUriAvailable = { stagedUri -> externalAudioStagingStore.isStagedUriAvailable(stagedUri) },
            onUpdateActiveExternalAudioIds = { survivingIds -> FoliaAndroidPlugin.setActiveExternalAudioIds(survivingIds) },
            executeAsync = { task -> externalAudioStagingExecutor.execute(task) },
            runOnUiThread = { task -> runOnUiThread(task) },
            isHostDestroyedOrFinishing = { isFinishing || isDestroyed },
            onDeliverPayload = ::deliverOrStageExternalAudioPayload,
            logger = AndroidNativeLogger("ExternalAudioCoordinator"),
        )
    }

    private fun deliverOrStageExternalAudioPayload(payload: ExternalIntentPayload) {
        pendingHandoff.deliverOrStageExternalIntent(
            payload = payload,
            isPluginReady = FoliaAndroidPlugin.activeInstance != null,
            isWebViewLoaded = webViewPageLoaded && bridge?.webView != null,
            onDeliverExternalIntentImmediately = ::dispatchExternalIntentToWebView,
        )
    }

    internal fun consumePendingOAuthCallbackUrl(): String? =
        pendingHandoff.consumePendingOAuthCallbackUrl()

    internal fun consumePendingExternalIntent(): ExternalIntentPayload? =
        pendingHandoff.consumePendingExternalIntent()

    internal fun consumePendingColdStartMediaResume(): Pair<Boolean, String?> =
        pendingHandoff.consumePendingColdStartMediaResume()

    internal fun consumePendingColdStartMediaResumeRequest(): ParsedIncomingIntent.ColdStartMediaResume? =
        pendingHandoff.consumePendingColdStartMediaResumeRequest()

    private fun postWebViewScript(script: String) {
        val webView = bridge?.webView ?: return
        webView.post { webView.evaluateJavascript(script, null) }
    }

    private fun dispatchExternalIntentToWebView(payload: ExternalIntentPayload) {
        val plugin = FoliaAndroidPlugin.activeInstance
        if (plugin != null) {
            plugin.emitExternalIntent(payload)
            return
        }
        postWebViewScript(IncomingIntentParser.buildWebDispatchScript(payload))
    }

    private fun flushPendingSharedContentToWebView() {
        if (bridge?.webView == null) return
        val payload = pendingHandoff.consumePendingSharedContent() ?: return
        postWebViewScript(IncomingShareIntentResolver.buildWebDispatchScript(payload))
    }

    private fun flushPendingExternalIntentToWebView() {
        pendingHandoff.flushPendingExternalIntentIfReady(
            isPluginReady = FoliaAndroidPlugin.activeInstance != null,
            isWebViewLoaded = webViewPageLoaded && bridge?.webView != null,
            onDeliver = ::dispatchExternalIntentToWebView,
        )
    }

    private fun dispatchSharedContentToWebView(payload: SharedContentPayload) {
        postWebViewScript(IncomingShareIntentResolver.buildWebDispatchScript(payload))
    }

    internal fun consumePendingVerificationLink(): DetectedVerificationLink? =
        pendingHandoff.consumePendingVerificationLink()

    internal fun readResolvedSystemUiMode(fallbackUiMode: Int): ResolvedSystemUiMode =
        requireThemeHostDelegate().readResolvedSystemUiMode(fallbackUiMode)

    private fun notifyActiveLoginDialogOfHostConfigChange(
        newConfig: Configuration? = null,
        multiWindowMode: Boolean = isInMultiWindowMode,
    ) {
        if (isFinishing || isDestroyed) return
        val activeLoginDialog = SourceWebViewLoginDialog.activeDialog ?: return
        if (activeLoginDialog.isAttachedTo(this)) {
            activeLoginDialog.onHostConfigurationChanged(
                newConfig = newConfig,
                isInMultiWindowMode = multiWindowMode,
            )
        }
    }

    internal fun syncSystemThemeWithCurrentOsUiMode(
        fallbackUiMode: Int = requireThemeHostDelegate().readActivityUiModeOrUndefined("syncSystemThemeWithCurrentOsUiMode"),
        applyWindowAppearance: Boolean = true,
    ): SystemThemeSnapshot = requireThemeHostDelegate().syncSystemThemeWithCurrentOsUiMode(
        fallbackUiMode = fallbackUiMode,
        applyWindowAppearance = applyWindowAppearance,
    )

    internal fun getSystemThemeSnapshot(): SystemThemeSnapshot =
        requireThemeHostDelegate().getSystemThemeSnapshot()

    internal fun setNativeThemeMode(rawMode: String?): SystemThemeSnapshot =
        requireThemeHostDelegate().setNativeThemeMode(rawMode)

    @Suppress("DEPRECATION")
    internal fun applyEdgeToEdgeWindowPolicy(targetWindow: android.view.Window?) {
        val sdkInt = sdkIntProvider()
        if (EdgeToEdgeWindowPolicy.shouldSetLegacyTransparentSystemBarColors(sdkInt)) {
            val customSetter = legacySystemBarColorSetter
            if (customSetter != null) {
                customSetter(Color.TRANSPARENT, Color.TRANSPARENT)
            } else if (targetWindow != null) {
                targetWindow.statusBarColor = Color.TRANSPARENT
                targetWindow.navigationBarColor = Color.TRANSPARENT
            }
        }
        if (
            isAtLeastSdk(Build.VERSION_CODES.Q, sdkIntProvider) &&
            EdgeToEdgeWindowPolicy.shouldDisableNavigationBarContrastEnforcement(sdkInt)
        ) {
            val customDisabler = contrastEnforcementDisabler
            if (customDisabler != null) {
                customDisabler()
            } else if (targetWindow != null) {
                targetWindow.isNavigationBarContrastEnforced = false
            }
        }
    }

    private fun configureEdgeToEdge() {
        WindowCompat.setDecorFitsSystemWindows(window, false)
        applyEdgeToEdgeWindowPolicy(window)
        applyNativeSurfaceBackground()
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
            val imeInsets = windowInsets.getInsets(WindowInsetsCompat.Type.ime())
            val imeBottom = imeInsets.bottom
            val sysAndCutout = windowInsets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout(),
            )
            val cutoutOnly = windowInsets.getInsets(WindowInsetsCompat.Type.displayCutout())
            val statusBarVisible = windowInsets.isVisible(WindowInsetsCompat.Type.statusBars())
            val navigationBarVisible = windowInsets.isVisible(WindowInsetsCompat.Type.navigationBars())
            val plan = MainActivityEdgeToEdgePolicy.compute(
                immersive = immersive,
                imeVisible = imeVisible,
                imeBottomPx = imeBottom,
                systemBarsAndCutout = EdgeInsetsPx(
                    left = sysAndCutout.left,
                    top = sysAndCutout.top,
                    right = sysAndCutout.right,
                    bottom = sysAndCutout.bottom,
                ),
                displayCutout = EdgeInsetsPx(
                    left = cutoutOnly.left,
                    top = cutoutOnly.top,
                    right = cutoutOnly.right,
                    bottom = cutoutOnly.bottom,
                ),
                density = resources.displayMetrics.density,
                statusBarVisible = statusBarVisible,
                navigationBarVisible = navigationBarVisible,
                isInMultiWindowMode = isInMultiWindowMode,
                imeInsets = EdgeInsetsPx(
                    left = imeInsets.left,
                    top = imeInsets.top,
                    right = imeInsets.right,
                    bottom = imeInsets.bottom,
                ),
            )
            if (
                view.paddingLeft != 0 ||
                view.paddingTop != 0 ||
                view.paddingRight != 0 ||
                view.paddingBottom != plan.decorBottomPaddingPx
            ) {
                view.setPadding(0, 0, 0, plan.decorBottomPaddingPx)
            }
            if (systemBarsTracker.update(plan.systemBarsState)) {
                dispatchSystemBarsState(plan.systemBarsState)
            }
            // Forward synchronized system-bar/cutout insets and single-consumed IME insets to WebView
            // so env(safe-area-inset-*) matches --android-safe-* without double IME compression.
            val forwardedInsets = Insets.of(
                plan.forwardedInsets.left,
                plan.forwardedInsets.top,
                plan.forwardedInsets.right,
                plan.forwardedInsets.bottom,
            )
            val forwardedImeInsets = Insets.of(
                plan.forwardedImeInsets.left,
                plan.forwardedImeInsets.top,
                plan.forwardedImeInsets.right,
                plan.forwardedImeInsets.bottom,
            )
            val passthroughInsets = WindowInsetsCompat.Builder(windowInsets)
                .setInsets(
                    WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout(),
                    forwardedInsets,
                )
                .setInsets(
                    WindowInsetsCompat.Type.ime(),
                    forwardedImeInsets,
                )
                .build()
            ViewCompat.onApplyWindowInsets(view, passthroughInsets)
        }
        ViewCompat.requestApplyInsets(root)
    }

    private fun resolveEffectiveImmersive(multiWindowMode: Boolean = isInMultiWindowMode): Boolean =
        SystemBarsState.resolveEffectiveImmersive(
            immersiveRequested = immersiveRequested,
            isInMultiWindowMode = multiWindowMode,
        )

    private fun resolveNativeSurfaceLight(): Boolean =
        requireThemeHostDelegate().snapshot().effectiveIsDaylight

    private fun resolveNativeSurfaceColorInt(light: Boolean = resolveNativeSurfaceLight()): Int =
        requireThemeHostDelegate().resolveNativeSurfaceColorInt(
            light = light,
            windowBackgroundColorProvider = { ContextCompat.getColor(this, R.color.folia_window_background) },
        )

    internal fun applyNativeSurfaceBackground(light: Boolean = resolveNativeSurfaceLight()) {
        val surfaceColor = resolveNativeSurfaceColorInt(light)
        val currentBackground = window.decorView.background as? ColorDrawable
        if (currentBackground?.color != surfaceColor) {
            window.setBackgroundDrawable(ColorDrawable(surfaceColor))
        }
        bridge?.webView?.setBackgroundColor(surfaceColor)
    }

    /**
     * Toggles true Android immersive fullscreen mode by hiding or restoring both
     * status and navigation bars with transient swipe reveal behavior.
     */
    fun setImmersiveMode(enabled: Boolean, onApplied: ((SystemBarsState) -> Unit)? = null) {
        immersiveRequested = enabled
        runOnUiThread {
            val multiWindowMode = isInMultiWindowMode
            val effectiveImmersive = resolveEffectiveImmersive(multiWindowMode)
            applyImmersiveToWindow(effectiveImmersive)
            val root = window.decorView
            val rootInsets = ViewCompat.getRootWindowInsets(root)
            val next = if (rootInsets != null) {
                val insetMask = when (
                    SystemBarsState.resolveSafeAreaInsetSource(
                        immersiveRequested = enabled,
                        isInMultiWindowMode = multiWindowMode,
                    )
                ) {
                    SafeAreaInsetSource.DISPLAY_CUTOUT_ONLY -> WindowInsetsCompat.Type.displayCutout()
                    SafeAreaInsetSource.SYSTEM_BARS_AND_CUTOUT ->
                        WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout()
                }
                val activeInsets = rootInsets.getInsets(insetMask)
                val imeVisible = rootInsets.isVisible(WindowInsetsCompat.Type.ime())
                val imeBottomPx = rootInsets.getInsets(WindowInsetsCompat.Type.ime()).bottom
                val statusBarVisible = if (effectiveImmersive) {
                    false
                } else {
                    rootInsets.isVisible(WindowInsetsCompat.Type.statusBars())
                }
                val navigationBarVisible = if (effectiveImmersive) {
                    false
                } else {
                    rootInsets.isVisible(WindowInsetsCompat.Type.navigationBars())
                }
                SystemBarsState.fromPixels(
                    topPx = activeInsets.top,
                    rightPx = activeInsets.right,
                    bottomPx = activeInsets.bottom,
                    leftPx = activeInsets.left,
                    density = resources.displayMetrics.density,
                    immersive = effectiveImmersive,
                    statusBarVisible = statusBarVisible,
                    navigationBarVisible = navigationBarVisible,
                    imeVisible = imeVisible,
                    isInMultiWindowMode = multiWindowMode,
                    imeBottomPx = imeBottomPx,
                )
            } else {
                currentSystemBarsState.copy(
                    insets = if (effectiveImmersive) SafeInsetsDp(0, 0, 0, 0) else currentSystemBarsState.insets,
                    immersive = effectiveImmersive,
                    statusBarVisible = !effectiveImmersive,
                    navigationBarVisible = !effectiveImmersive,
                    isInMultiWindowMode = multiWindowMode,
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
        systemBarsTracker.setExplicitLightSystemBars(light)
        runOnUiThread {
            applySystemBarAppearanceToWindow(light)
        }
    }

    private fun applySystemBarAppearanceToWindow(light: Boolean = lightSystemBarsRequested) {
        val controller = WindowInsetsControllerCompat(window, window.decorView)
        controller.isAppearanceLightStatusBars = light
        controller.isAppearanceLightNavigationBars = light
        applyNativeSurfaceBackground()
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
        postWebViewScript(SystemBarsState.buildWebSyncScript(state))
    }

    private fun pushLaunchContextToWebView() {
        postWebViewScript(AndroidLaunchContextPolicy.buildWebSyncScript(getLaunchContextSnapshot()))
    }

    internal fun applyWebViewRendererPriority(webView: WebView) {
        if (isAtLeastSdk(Build.VERSION_CODES.O, sdkIntProvider)) {
            // Keep the sandboxed WebView renderer bound at IMPORTANT priority even when the
            // Activity is hidden in the background so Android's Cached Apps Freezer / OEM memory
            // managers do not suspend Chromium's <audio> pipeline, AudioContext, or media controls.
            webView.setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false)
        }
    }

    internal fun applyWebViewScrollbarPolicy(webView: WebView) {
        webView.isVerticalScrollBarEnabled = false
        webView.isHorizontalScrollBarEnabled = false
    }

    internal fun applyWebViewDarkeningPolicy(
        settings: WebSettings?,
        isFeatureSupported: (String) -> Boolean = WebViewFeature::isFeatureSupported,
        disableAlgorithmicDarkening: (WebSettings?) -> Unit = ::disableWebViewAlgorithmicDarkening,
        disableLegacyForceDark: (WebSettings?) -> Unit = ::disableLegacyWebViewForceDark,
    ): WebViewDarkeningGuardAction {
        val supportsAlgorithmicDarkening = isFeatureSupported(WebViewFeature.ALGORITHMIC_DARKENING)
        val supportsLegacyForceDark = !supportsAlgorithmicDarkening &&
            isLegacyForceDarkFeatureSupported(isFeatureSupported)
        val action = resolveWebViewDarkeningGuardAction(
            isAlgorithmicDarkeningSupported = supportsAlgorithmicDarkening,
            isLegacyForceDarkSupported = supportsLegacyForceDark,
        )
        runCatching {
            when (action) {
                WebViewDarkeningGuardAction.DISABLE_ALGORITHMIC_DARKENING -> disableAlgorithmicDarkening(settings)
                WebViewDarkeningGuardAction.DISABLE_LEGACY_FORCE_DARK -> disableLegacyForceDark(settings)
                WebViewDarkeningGuardAction.NONE -> Unit
            }
        }.onFailure { err ->
            logMainDebug("[configureWebView] Failed to apply WebView darkening policy action=$action", err)
        }
        return action
    }

    private fun disableWebViewAlgorithmicDarkening(settings: WebSettings?) {
        val target = settings ?: return
        if (WebViewFeature.isFeatureSupported(WebViewFeature.ALGORITHMIC_DARKENING)) {
            WebSettingsCompat.setAlgorithmicDarkeningAllowed(target, false)
        }
    }

    @Suppress("DEPRECATION")
    private fun isLegacyForceDarkFeatureSupported(isFeatureSupported: (String) -> Boolean): Boolean =
        isFeatureSupported(WebViewFeature.FORCE_DARK)

    @Suppress("DEPRECATION")
    private fun disableLegacyWebViewForceDark(settings: WebSettings?) {
        val target = settings ?: return
        if (WebViewFeature.isFeatureSupported(WebViewFeature.FORCE_DARK)) {
            WebSettingsCompat.setForceDark(target, WebSettingsCompat.FORCE_DARK_OFF)
        }
    }

    private fun attachWebViewThemeDocumentStartSync(webView: WebView) {
        requireThemeHostDelegate().attachWebViewThemeSyncHost(
            WebViewThemeScriptSyncHost(
                isDocumentStartScriptSupported = {
                    WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)
                },
                registerDocumentStartScript = { script ->
                    if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
                        val handler = WebViewCompat.addDocumentStartJavaScript(webView, script, setOf("*"))
                        DocumentStartScriptRemover { handler.remove() }
                    } else {
                        null
                    }
                },
                evaluateScriptFallback = { script ->
                    webView.post { webView.evaluateJavascript(script, null) }
                },
            ),
        )
    }

    private fun injectLaunchContextIntoWebView(webView: WebView) {
        val script = AndroidLaunchContextPolicy.buildWebSyncScript(getLaunchContextSnapshot())
        if (WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            runCatching {
                WebViewCompat.addDocumentStartJavaScript(webView, script, setOf("*"))
            }.onFailure { err ->
                logMainDebug("[configureWebView] Failed to register document-start launch context script", err)
            }
        }
        webView.post { webView.evaluateJavascript(script, null) }
    }

    private fun configureWebView() {
        val webView = bridge?.webView ?: return
        applyNativeSurfaceBackground()
        webView.overScrollMode = android.view.View.OVER_SCROLL_NEVER
        applyWebViewScrollbarPolicy(webView)
        webView.settings.apply {
            mediaPlaybackRequiresUserGesture = false
            domStorageEnabled = true
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            setSupportZoom(false)
            builtInZoomControls = false
            displayZoomControls = false
        }
        applyWebViewDarkeningPolicy(webView.settings)
        applyWebViewRendererPriority(webView)
        attachWebViewThemeDocumentStartSync(webView)
        injectLaunchContextIntoWebView(webView)
        bridge.webViewClient = FoliaBridgeWebViewClient(
            bridge = bridge,
            neteaseBridge = neteaseBridge,
            sourceHttpProxy = coverSourceProxy,
            localMediaProxy = localMediaProxy,
            localCoverStore = localCoverStore,
            sdkIntProvider = sdkIntProvider,
            onPageReloadStarted = {
                handlePageReloadStarted()
                pushLaunchContextToWebView()
                requireThemeHostDelegate().pushSystemThemeFallbackIfNeeded()
            },
            onPageCommitVisibleCallback = {
                splashHoldController.markWebViewReady()
                pushLaunchContextToWebView()
                requireThemeHostDelegate().pushSystemThemeFallbackIfNeeded()
            },
            onPageReady = {
                webViewPageLoaded = true
                splashHoldController.markWebViewReady()
                pushLaunchContextToWebView()
                requireThemeHostDelegate().pushSystemThemeFallbackIfNeeded()
                systemBarsTracker.markPageReloaded()
                systemBarsTracker.consumePendingSync()?.let { pushSystemBarsStateToWebView(it) }
                requireFoldablePostureDelegate().onPageReady()
                flushPendingSharedContentToWebView()
                flushPendingExternalIntentToWebView()
            },
        )
        pushLaunchContextToWebView()
    }

    private fun syncBackCallbackEnabled(enabled: Boolean) {
        val customSetter = backCallbackEnabledSetter
        if (customSetter != null) {
            customSetter(enabled)
            return
        }
        runOnUiThread {
            backPressedCallback?.isEnabled = enabled
        }
    }

    /**
     * Enables or disables native Back gesture interception driven by frontend navigation state.
     * Keeping the callback disabled on the root home screen allows Android 13+ predictive back-to-home preview.
     */
    fun setBackInterceptionEnabled(enabled: Boolean) {
        if (backInterceptionController.setEnabled(enabled)) {
            syncBackCallbackEnabled(enabled)
        }
    }

    internal fun resetBackInterceptionForPageReload() {
        if (backInterceptionController.resetForPageReload()) {
            syncBackCallbackEnabled(false)
        }
    }

    internal fun handlePageReloadStarted(
        onResetMediaBridge: () -> Unit = { FoliaAndroidPlugin.resetActiveMediaBridgeForPageReload() },
        onResetStagedExport: () -> Unit = { FoliaAndroidPlugin.resetActiveStagedExportForPageReload() },
    ) {
        webViewPageLoaded = false
        resetBackInterceptionForPageReload()
        clearGestureExclusionRects()
        onResetMediaBridge()
        onResetStagedExport()
    }

    /**
     * Applies planned physical-pixel system gesture exclusion rects on Android 10 (API 29) and above.
     * Safely no-ops on API 24–28.
     */
    internal fun applyGestureExclusionRects(
        webView: WebView?,
        rects: List<ExclusionRectPx>,
    ): Boolean {
        if (!isAtLeastSdk(Build.VERSION_CODES.Q, sdkIntProvider)) {
            return false
        }
        val androidRects = rects.map { Rect(it.left, it.top, it.right, it.bottom) }
        val customApplier = gestureExclusionRectsApplier
        if (customApplier != null) {
            customApplier(androidRects)
            return true
        }
        val target = webView ?: return false
        ViewCompat.setSystemGestureExclusionRects(target, androidRects)
        return true
    }

    /**
     * Converts web CSS exclusion rects into physical pixels, applies per-edge 200dp budget clamping,
     * deduplicates unchanged sets, and registers them on the WebView (API 29+).
     */
    fun setGestureExclusionRects(cssRects: List<CssExclusionRect>) {
        runOnUiThread {
            val webView = bridge?.webView ?: return@runOnUiThread
            val density = resources.displayMetrics.density
            val planned = SystemGestureExclusionPlanner.plan(
                cssRects = cssRects,
                viewWidthPx = webView.width,
                viewHeightPx = webView.height,
                density = density,
                scale = density,
            )
            if (gestureExclusionTracker.update(planned)) {
                applyGestureExclusionRects(webView, planned)
            }
        }
    }

    internal fun clearGestureExclusionRects() {
        if (!gestureExclusionTracker.clear()) return
        val customApplier = gestureExclusionRectsApplier
        if (customApplier != null) {
            applyGestureExclusionRects(null, emptyList())
            return
        }
        runOnUiThread {
            applyGestureExclusionRects(bridge?.webView, emptyList())
        }
    }

    /**
     * Notifies the loaded WebView (API 29+) to invalidate its gesture-exclusion deduplication cache
     * and resubmit visible exclusion rects after native cleared them on config/multi-window changes.
     */
    internal fun dispatchGestureExclusionResyncToWebView(): Boolean {
        if (!isAtLeastSdk(Build.VERSION_CODES.Q, sdkIntProvider)) {
            return false
        }
        if (isFinishing || isDestroyed || !webViewPageLoaded) {
            return false
        }
        val customDispatcher = gestureExclusionResyncDispatcher
        if (customDispatcher != null) {
            customDispatcher()
            return true
        }
        val webView = bridge?.webView ?: return false
        val js = SystemGestureExclusionPlanner.buildWebResyncScript()
        webView.post { webView.evaluateJavascript(js, null) }
        return true
    }

    private fun installBackHandler() {
        val callback = object : OnBackPressedCallback(backInterceptionController.isEnabled) {
            override fun handleOnBackPressed() {
                val webView = bridge?.webView
                if (webView == null) {
                    if (MainActivityBackPolicy.resolveBackDecision(hasWebView = false, jsResult = null) ==
                        MainActivityBackDecision.MOVE_TASK_TO_BACK
                    ) {
                        moveTaskToBack(true)
                    }
                    return
                }
                webView.evaluateJavascript(MainActivityBackPolicy.BACK_DISPATCH_SCRIPT) { raw ->
                    if (MainActivityBackPolicy.resolveBackDecision(hasWebView = true, jsResult = raw) ==
                        MainActivityBackDecision.MOVE_TASK_TO_BACK
                    ) {
                        moveTaskToBack(true)
                    }
                }
            }
        }
        backPressedCallback = callback
        onBackPressedDispatcher.addCallback(this, callback)
    }

    internal fun hasNotificationPermission(): Boolean {
        if (!isAtLeastSdk(Build.VERSION_CODES.TIRAMISU, sdkIntProvider)) {
            return true
        }
        notificationPermissionChecker?.let { return it.invoke() }
        return ContextCompat.checkSelfPermission(
            this,
            Manifest.permission.POST_NOTIFICATIONS,
        ) == PackageManager.PERMISSION_GRANTED
    }

    private fun evaluateNotificationAvailability(operation: String): Boolean {
        val pkgName = runCatching { packageName }
            .onFailure { e ->
                logMainDebug("[$operation] Failed to read packageName; falling back to empty string", e)
            }
            .getOrDefault("")
        val snapshot = AndroidSystemHealthEvaluator(
            sdkIntProvider = sdkIntProvider,
            probe = AndroidSystemHealthProbe(this, sdkIntProvider),
        ).evaluate(pkgName)
        return snapshot.notificationsEnabled && !snapshot.mediaChannelMuted
    }

    internal fun areNotificationsUsable(
        runtimePermissionGranted: Boolean = hasNotificationPermission(),
    ): Boolean {
        notificationAvailabilityChecker?.let { return it.invoke() }
        if (!runtimePermissionGranted) {
            return false
        }
        return evaluateNotificationAvailability("areNotificationsUsable")
    }

    internal fun checkAndRepostNotificationOnResume(): Boolean {
        val permissionGranted = hasNotificationPermission()
        val currentlyUsable = areNotificationsUsable(runtimePermissionGranted = permissionGranted)
        val shouldRepost = shouldRepostNotificationOnAvailabilityChange(
            previouslyUsable = lastNotificationsUsable,
            currentlyUsable = currentlyUsable,
        )
        lastNotificationsUsable = currentlyUsable
        lastNotificationPermissionGranted = permissionGranted
        if (shouldRepost) {
            (notificationRepostHandler ?: MediaPlaybackService::repostNotificationAfterPermissionGrant).invoke()
        }
        return shouldRepost
    }

    fun ensureNotificationPermissionIfNeeded() {
        if (!isAtLeastSdk(Build.VERSION_CODES.TIRAMISU, sdkIntProvider) || notificationPermissionRequested) {
            return
        }
        val granted = hasNotificationPermission()
        lastNotificationPermissionGranted = granted
        lastNotificationsUsable = if (granted) {
            areNotificationsUsable(runtimePermissionGranted = true)
        } else {
            false
        }
        if (!granted) {
            notificationPermissionRequested = true
            val permissions = arrayOf(Manifest.permission.POST_NOTIFICATIONS)
            val customRequester = notificationPermissionRequester
            if (customRequester != null) {
                customRequester.invoke(permissions, REQUEST_CODE_POST_NOTIFICATIONS)
            } else {
                runOnUiThread {
                    ActivityCompat.requestPermissions(
                        this,
                        permissions,
                        REQUEST_CODE_POST_NOTIFICATIONS,
                    )
                }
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
                val appAndChannelUsable = notificationAvailabilityChecker?.invoke()
                    ?: evaluateNotificationAvailability("onRequestPermissionsResult")
                lastNotificationsUsable = appAndChannelUsable
                if (appAndChannelUsable) {
                    (notificationRepostHandler ?: MediaPlaybackService::repostNotificationAfterPermissionGrant).invoke()
                }
            } else {
                lastNotificationsUsable = false
            }
        }
    }

    private fun resyncWindowOrConfigChange(
        newConfig: Configuration,
        initialMultiWindow: Boolean,
        syncMultiWindowBars: Boolean,
    ) {
        MainActivityWindowResyncCoordinator.resyncOnWindowOrConfigChange(
            uiMode = newConfig.uiMode,
            initialMultiWindow = initialMultiWindow,
            latestMultiWindowProvider = { isInMultiWindowMode },
            clearGestureExclusionRects = ::clearGestureExclusionRects,
            handleUiModeConfigurationChange = { requireThemeHostDelegate().handleUiModeConfigurationChange(it) },
            notifyActiveLoginDialog = {
                notifyActiveLoginDialogOfHostConfigChange(
                    newConfig = newConfig,
                    multiWindowMode = initialMultiWindow,
                )
            },
            applyImmersiveForMultiWindow = { multiWindow ->
                applyImmersiveToWindow(resolveEffectiveImmersive(multiWindow))
                if (syncMultiWindowBars) {
                    syncMultiWindowSystemBarsState(multiWindow)
                }
            },
            applyNativeSurfaceBackground = ::applyNativeSurfaceBackground,
            requestApplyInsets = { ViewCompat.requestApplyInsets(window.decorView) },
            postToNextFrame = { task -> window.decorView.post(task) },
            dispatchGestureExclusionResyncToWebView = ::dispatchGestureExclusionResyncToWebView,
            reprojectFoldablePosture = { requireFoldablePostureDelegate().reproject() },
        )
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        resyncWindowOrConfigChange(
            newConfig = newConfig,
            initialMultiWindow = isInMultiWindowMode,
            syncMultiWindowBars = false,
        )
    }

    private fun syncMultiWindowSystemBarsState(multiWindow: Boolean) {
        val effectiveImmersive = resolveEffectiveImmersive(multiWindow)
        val next = systemBarsTracker.snapshot().copy(
            immersive = effectiveImmersive,
            isInMultiWindowMode = multiWindow,
        )
        if (systemBarsTracker.update(next)) {
            dispatchSystemBarsState(next)
        }
    }

    override fun onMultiWindowModeChanged(isInMultiWindowMode: Boolean, newConfig: Configuration) {
        super.onMultiWindowModeChanged(isInMultiWindowMode, newConfig)
        resyncWindowOrConfigChange(
            newConfig = newConfig,
            initialMultiWindow = isInMultiWindowMode,
            syncMultiWindowBars = true,
        )
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) {
            if (resolveEffectiveImmersive()) {
                applyImmersiveToWindow(true)
            } else {
                applySystemBarAppearanceToWindow()
            }
        }
    }

    override fun onResume() {
        super.onResume()
        MainActivityBackgroundTransitionCoordinator.onResume(
            emitBackgroundState = { isBackground ->
                FoliaAndroidPlugin.activeInstance?.emitBackgroundState(isBackground)
            },
        )
        syncSystemThemeWithCurrentOsUiMode(applyWindowAppearance = false)
        applySystemBarAppearanceToWindow()
        checkAndRepostNotificationOnResume()
        requireNetworkHostDelegate().refreshNetworkPolicyOnResume()
        if (!isFinishing && !isDestroyed) {
            val activeLoginDialog = SourceWebViewLoginDialog.activeDialog
            if (activeLoginDialog != null && activeLoginDialog.isAttachedTo(this)) {
                activeLoginDialog.onHostResumed()
            }
        }
        val plugin = FoliaAndroidPlugin.activeInstance
        pendingHandoff.dispatchOnResume(
            pluginAvailable = plugin != null,
            onDeliverOAuth = { pendingOAuth ->
                plugin?.handleIncomingSoundCloudOAuthCallback(pendingOAuth)
            },
            onHostResumed = {
                plugin?.onHostResumed()
            },
            onDeliverVerification = { pending ->
                plugin?.handleIncomingVerificationLink(pending)
            },
            webViewPageLoaded = webViewPageLoaded && bridge?.webView != null,
            onFlushSharedContent = ::dispatchSharedContentToWebView,
        )
        flushPendingExternalIntentToWebView()
    }

    override fun onPause() {
        MainActivityBackgroundTransitionCoordinator.onPause(
            isInMultiWindowMode = isInMultiWindowMode,
            ensureForegroundForBackground = MediaPlaybackService::ensureForegroundForBackground,
            emitBackgroundState = { isBackground ->
                FoliaAndroidPlugin.activeInstance?.emitBackgroundState(isBackground)
            },
        )
        super.onPause()
    }

    override fun onStart() {
        super.onStart()
        appInForeground.set(true)
        bridge?.webView?.resumeTimers()
        MainActivityBackgroundTransitionCoordinator.onStart(
            emitBackgroundState = { isBackground ->
                FoliaAndroidPlugin.activeInstance?.emitBackgroundState(isBackground)
            },
        )
        if (resolveEffectiveImmersive()) {
            applyImmersiveToWindow(true)
        } else {
            applySystemBarAppearanceToWindow()
        }
        systemBarsTracker.consumePendingSync()?.let { pushSystemBarsStateToWebView(it) }
        requireFoldablePostureDelegate().onStart()
    }

    override fun onStop() {
        appInForeground.set(false)
        foldablePostureDelegate?.unregisterListener()
        MainActivityBackgroundTransitionCoordinator.onStop(
            ensureForegroundForBackground = MediaPlaybackService::ensureForegroundForBackground,
            emitBackgroundState = { isBackground ->
                FoliaAndroidPlugin.activeInstance?.emitBackgroundState(isBackground)
            },
        )
        super.onStop()
    }

    override fun onTrimMemory(level: Int) {
        super.onTrimMemory(level)
        MainActivityLifecycleCleanup.handleTrimMemory(
            level = level,
            isPlaybackActive = MediaPlaybackService.isCurrentPlaybackActive(),
            executeAsync = { task -> FoliaHttpClients.dispatcher.executorService.execute(task) },
            evictIdleConnections = { FoliaHttpClients.evictIdleConnections() },
        )
    }

    override fun onDestroy() {
        themeHostDelegate?.detachWebViewThemeSyncHost()
        networkHostDelegate?.unregisterDataSaverReceiver()
        networkHostDelegate?.unregisterNetworkCallback()
        externalAudioStagingExecutor.shutdownNow()
        if (localCoverStoreInitialized.get()) {
            localCoverStore.close()
        }
        MainActivityLifecycleCleanup.handleDestroy(
            cancelScopedRequests = { FoliaHttpClients.cancelByTag(httpScopeTag) },
            closeNeteaseBridge = { neteaseBridge.close() },
            dismissLoginDialog = { SourceWebViewLoginDialog.dismissForHost(this) },
        )
        super.onDestroy()
    }
}
