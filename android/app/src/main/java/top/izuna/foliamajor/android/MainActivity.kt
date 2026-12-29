package top.izuna.foliamajor.android

import android.Manifest
import android.app.SearchManager
import android.app.UiModeManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.content.res.Configuration
import android.content.res.Resources
import android.graphics.Color
import android.graphics.Rect
import android.graphics.drawable.ColorDrawable
import android.media.AudioManager
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.MediaStore
import android.view.View
import android.webkit.WebSettings
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.appcompat.app.AppCompatDelegate
import androidx.core.app.ActivityCompat
import androidx.core.content.ContextCompat
import androidx.core.content.IntentCompat
import androidx.core.content.edit
import androidx.core.graphics.Insets
import androidx.core.net.toUri
import androidx.core.splashscreen.SplashScreen.Companion.installSplashScreen
import androidx.core.util.Consumer
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.window.java.layout.WindowInfoTrackerCallbackAdapter
import androidx.window.layout.FoldingFeature
import androidx.window.layout.WindowInfoTracker
import androidx.window.layout.WindowLayoutInfo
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
        private const val PREFS_NATIVE_THEME = "folia_native_theme"
        private const val KEY_NATIVE_THEME_MODE = "mode"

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
    }

    private val systemBarsTracker = SystemBarsStateTracker()
    private val foldablePostureCoordinator = FoldablePostureReprojectionCoordinator()
    private var windowInfoTrackerAdapter: WindowInfoTrackerCallbackAdapter? = null
    private var windowLayoutInfoConsumer: Consumer<WindowLayoutInfo>? = null
    private var foldableLayoutChangeListener: View.OnLayoutChangeListener? = null
    private var foldableObservedWebView: View? = null
    private var foldableObservedDecorView: View? = null
    private var systemThemeTracker = SystemThemeStateTracker()

    val currentSystemBarsState: SystemBarsState
        get() = systemBarsTracker.snapshot()

    val currentFoldablePostureState: FoldablePostureState
        get() = foldablePostureCoordinator.snapshot()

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
    private val networkTracker = NetworkTransitionTracker()

    val currentNetworkSnapshot: NetworkSnapshot
        get() = networkTracker.current()

    private var networkCallback: ConnectivityManager.NetworkCallback? = null
    private var dataSaverReceiver: BroadcastReceiver? = null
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
    private val localCoverStore: AndroidLocalCoverStore by lazy {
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

    val isBackInterceptionEnabled: Boolean
        get() = backInterceptionController.isEnabled

    override fun onCreate(savedInstanceState: Bundle?) {
        val initialThemeMode = readPersistedNativeThemeMode()
        val initialSystemUiMode = readSystemUiMode(
            runCatching { resources?.configuration?.uiMode }.getOrNull()
                ?: SystemThemeStateTracker.UI_MODE_NIGHT_UNDEFINED,
        )
        systemThemeTracker = SystemThemeStateTracker(
            initialMode = initialThemeMode,
            initialUiMode = initialSystemUiMode,
        )
        applyApplicationNightMode(initialThemeMode)
        val splashScreen = installSplashScreen()
        splashHoldController.markStarted()
        splashScreen.setKeepOnScreenCondition { splashHoldController.shouldKeepOnScreen() }
        registerPlugin(FoliaAndroidPlugin::class.java)
        super.onCreate(savedInstanceState)

        // Ensure hardware volume keys always adjust media volume before audio playback begins.
        volumeControlStream = AudioManager.STREAM_MUSIC

        intentState.restoreFromBundle(savedInstanceState)
        immersiveRequested = intentState.immersiveRequested
        notificationPermissionRequested = intentState.notificationPermissionRequested
        val initialPermissionGranted = hasNotificationPermission()
        lastNotificationPermissionGranted = initialPermissionGranted
        lastNotificationsUsable = areNotificationsUsable(runtimePermissionGranted = initialPermissionGranted)
        val initialLightBars = if (savedInstanceState != null) {
            intentState.lightSystemBarsRequested
        } else {
            systemThemeTracker.snapshot().effectiveIsDaylight
        }
        systemBarsTracker.setLightSystemBars(initialLightBars)

        configureEdgeToEdge()
        configureWebView()
        installBackHandler()
        registerNetworkCallback()
        registerDataSaverReceiver()
        handleIncomingIntent(intent, isRestoredFromSavedState = savedInstanceState != null)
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
                try {
                    contentResolver.getType(uri)
                } catch (_: SecurityException) {
                    null
                } catch (_: IllegalArgumentException) {
                    null
                }
            },
        ) ?: return null
        return extracted to uriByRaw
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
            stageUri = { rawUri, fallbackMimeType, protectedIds ->
                val uri = uriByRaw[rawUri] ?: rawUri.toUri()
                externalAudioStagingStore.stageContentUri(
                    context = appContext,
                    uri = uri,
                    fallbackMimeType = fallbackMimeType,
                    protectedIds = protectedIds,
                )
            },
            isStagedUriAvailable = { stagedUri -> externalAudioStagingStore.isStagedUriAvailable(stagedUri) },
            onUpdateActiveExternalAudioIds = { survivingIds -> FoliaAndroidPlugin.setActiveExternalAudioIds(survivingIds) },
            executeAsync = { task -> externalAudioStagingExecutor.execute(task) },
            runOnUiThread = { task -> runOnUiThread(task) },
            isHostDestroyedOrFinishing = { isFinishing || isDestroyed },
            onDeliverPayload = ::deliverOrStageExternalAudioPayload,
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

    private fun dispatchExternalIntentToWebView(payload: ExternalIntentPayload) {
        val plugin = FoliaAndroidPlugin.activeInstance
        if (plugin != null) {
            plugin.emitExternalIntent(payload)
            return
        }
        val webView = bridge?.webView ?: return
        val js = IncomingIntentParser.buildWebDispatchScript(payload)
        webView.post { webView.evaluateJavascript(js, null) }
    }

    private fun flushPendingSharedContentToWebView() {
        val webView = bridge?.webView ?: return
        val payload = pendingHandoff.consumePendingSharedContent() ?: return
        val js = IncomingShareIntentResolver.buildWebDispatchScript(payload)
        webView.post { webView.evaluateJavascript(js, null) }
    }

    private fun flushPendingExternalIntentToWebView() {
        pendingHandoff.flushPendingExternalIntentIfReady(
            isPluginReady = FoliaAndroidPlugin.activeInstance != null,
            isWebViewLoaded = webViewPageLoaded && bridge?.webView != null,
            onDeliver = ::dispatchExternalIntentToWebView,
        )
    }

    private fun dispatchSharedContentToWebView(payload: SharedContentPayload) {
        val webView = bridge?.webView ?: return
        val js = IncomingShareIntentResolver.buildWebDispatchScript(payload)
        webView.post { webView.evaluateJavascript(js, null) }
    }

    internal fun consumePendingVerificationLink(): DetectedVerificationLink? =
        pendingHandoff.consumePendingVerificationLink()

    private fun readPersistedNativeThemeMode(): NativeThemeMode {
        return try {
            val prefs = getSharedPreferences(PREFS_NATIVE_THEME, Context.MODE_PRIVATE)
            NativeThemeMode.fromWireValue(prefs.getString(KEY_NATIVE_THEME_MODE, null))
        } catch (_: Exception) {
            NativeThemeMode.SYSTEM
        }
    }

    private fun persistNativeThemeMode(mode: NativeThemeMode) {
        try {
            getSharedPreferences(PREFS_NATIVE_THEME, Context.MODE_PRIVATE).edit {
                putString(KEY_NATIVE_THEME_MODE, mode.wireValue)
            }
        } catch (_: Exception) {
            // Ignore preference write failure.
        }
    }

    internal fun readResolvedSystemUiMode(fallbackUiMode: Int): ResolvedSystemUiMode {
        val globalUiMode = runCatching {
            globalSystemUiModeProvider?.invoke() ?: Resources.getSystem()?.configuration?.uiMode
        }.getOrNull()
        val appUiMode = runCatching {
            applicationContext?.resources?.configuration?.uiMode
        }.getOrNull()
        return SystemThemeStateTracker.resolvePreferredSystemUiMode(
            globalSystemUiMode = globalUiMode,
            applicationUiMode = appUiMode,
            fallbackUiMode = fallbackUiMode,
        )
    }

    private fun readSystemUiMode(fallbackUiMode: Int): Int =
        readResolvedSystemUiMode(fallbackUiMode).uiMode

    private fun applyApplicationNightMode(mode: NativeThemeMode) {
        runCatching {
            AppCompatDelegate.setDefaultNightMode(SystemThemeStateTracker.resolveAppCompatNightMode(mode))
        }
        if (isAtLeastSdk(Build.VERSION_CODES.S, sdkIntProvider)) {
            runCatching {
                val uiModeManager = getSystemService(UiModeManager::class.java)
                uiModeManager?.setApplicationNightMode(SystemThemeStateTracker.resolveUiModeManagerNightMode(mode))
            }
        }
    }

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
        fallbackUiMode: Int = runCatching { resources?.configuration?.uiMode }.getOrNull()
            ?: SystemThemeStateTracker.UI_MODE_NIGHT_UNDEFINED,
        applyWindowAppearance: Boolean = true,
    ): SystemThemeSnapshot {
        val resolved = readResolvedSystemUiMode(fallbackUiMode)
        val isAppNightModeOverridden = !resolved.fromGlobalSystemResources &&
            isAtLeastSdk(Build.VERSION_CODES.S, sdkIntProvider) &&
            systemThemeTracker.snapshot().mode != NativeThemeMode.SYSTEM
        val next = systemThemeTracker.updateSystemUiMode(
            uiMode = resolved.uiMode,
            isAppNightModeOverridden = isAppNightModeOverridden,
        ) ?: return systemThemeTracker.snapshot()
        systemBarsTracker.setLightSystemBars(next.effectiveIsDaylight)
        if (applyWindowAppearance) {
            runOnUiThread {
                if (!isFinishing && !isDestroyed) {
                    applySystemBarAppearanceToWindow(next.effectiveIsDaylight)
                }
            }
        }
        dispatchSystemThemeChanged(next)
        return next
    }

    internal fun getSystemThemeSnapshot(): SystemThemeSnapshot =
        syncSystemThemeWithCurrentOsUiMode()

    internal fun setNativeThemeMode(rawMode: String?): SystemThemeSnapshot {
        val mode = NativeThemeMode.fromWireValue(rawMode)
        persistNativeThemeMode(mode)
        val refreshedSystemUiMode = if (mode == NativeThemeMode.SYSTEM) {
            val resolved = readResolvedSystemUiMode(
                runCatching { resources?.configuration?.uiMode }.getOrNull()
                    ?: SystemThemeStateTracker.UI_MODE_NIGHT_UNDEFINED,
            )
            val isAppNightModeOverridden = isAtLeastSdk(Build.VERSION_CODES.S, sdkIntProvider) &&
                systemThemeTracker.snapshot().mode != NativeThemeMode.SYSTEM
            if (resolved.fromGlobalSystemResources || !isAppNightModeOverridden) {
                resolved.uiMode
            } else {
                null
            }
        } else {
            null
        }
        val changed = systemThemeTracker.setThemeMode(
            mode = mode,
            refreshedSystemUiMode = refreshedSystemUiMode,
        )
        val snapshot = changed ?: systemThemeTracker.snapshot()
        systemBarsTracker.setLightSystemBars(snapshot.effectiveIsDaylight)
        runOnUiThread {
            applySystemBarAppearanceToWindow(snapshot.effectiveIsDaylight)
            applyApplicationNightMode(mode)
            notifyActiveLoginDialogOfHostConfigChange(
                newConfig = resources.configuration,
                multiWindowMode = isInMultiWindowMode,
            )
        }
        if (changed != null) {
            dispatchSystemThemeChanged(changed)
        }
        return snapshot
    }

    private fun handleUiModeConfigurationChange(uiMode: Int) {
        syncSystemThemeWithCurrentOsUiMode(fallbackUiMode = uiMode)
    }

    private fun dispatchSystemThemeChanged(snapshot: SystemThemeSnapshot) {
        val plugin = FoliaAndroidPlugin.activeInstance
        if (plugin != null) {
            plugin.emitSystemThemeChanged(snapshot)
            return
        }
        val webView = bridge?.webView ?: return
        val js = SystemThemeStateTracker.buildWebSyncScript(snapshot)
        webView.post { webView.evaluateJavascript(js, null) }
    }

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

    private fun resolveNativeSurfaceLight(): Boolean = systemThemeTracker.snapshot().effectiveIsDaylight

    private fun resolveNativeSurfaceColorInt(light: Boolean = resolveNativeSurfaceLight()): Int {
        if (systemThemeTracker.snapshot().mode == NativeThemeMode.SYSTEM) {
            val activityConfigMatchesPolarity = runCatching {
                SystemThemeStateTracker.resolveSystemIsDaylight(
                    uiMode = resources.configuration.uiMode,
                    defaultDaylight = light,
                ) == light
            }.getOrDefault(false)
            if (activityConfigMatchesPolarity) {
                val resourceColor = runCatching {
                    ContextCompat.getColor(this, R.color.folia_window_background)
                }.getOrNull()
                if (resourceColor != null && resourceColor != 0) {
                    return resourceColor
                }
            }
        }
        return EdgeToEdgeWindowPolicy.resolveSurfaceBackgroundColorInt(light)
    }

    private fun applyNativeSurfaceBackground(light: Boolean = resolveNativeSurfaceLight()) {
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
        systemBarsTracker.setLightSystemBars(light)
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
        val webView = bridge?.webView ?: return
        val js = SystemBarsState.buildWebSyncScript(state)
        webView.post { webView.evaluateJavascript(js, null) }
    }

    private fun pushFoldablePostureStateToWebView(state: FoldablePostureState) {
        val webView = bridge?.webView ?: return
        val js = FoldablePostureState.buildWebSyncScript(state)
        webView.post { webView.evaluateJavascript(js, null) }
    }

    private fun registerFoldablePostureListener() {
        if (windowLayoutInfoConsumer == null) {
            val adapter = windowInfoTrackerAdapter
                ?: WindowInfoTrackerCallbackAdapter(WindowInfoTracker.getOrCreate(this)).also {
                    windowInfoTrackerAdapter = it
                }
            val consumer = Consumer<WindowLayoutInfo> { layoutInfo ->
                handleWindowLayoutInfo(layoutInfo)
            }
            windowLayoutInfoConsumer = consumer
            adapter.addWindowLayoutInfoListener(this, ContextCompat.getMainExecutor(this), consumer)
        }
        if (foldableLayoutChangeListener == null) {
            val listener = View.OnLayoutChangeListener { _, _, _, _, _, _, _, _, _ ->
                reprojectFoldablePosture()
            }
            foldableLayoutChangeListener = listener
            val webView = bridge?.webView
            if (webView != null) {
                webView.addOnLayoutChangeListener(listener)
                foldableObservedWebView = webView
            }
            val decorView = window?.decorView
            if (decorView != null && decorView !== webView) {
                decorView.addOnLayoutChangeListener(listener)
                foldableObservedDecorView = decorView
            }
        }
    }

    private fun unregisterFoldablePostureListener() {
        val consumer = windowLayoutInfoConsumer
        if (consumer != null) {
            windowLayoutInfoConsumer = null
            windowInfoTrackerAdapter?.removeWindowLayoutInfoListener(consumer)
        }
        val listener = foldableLayoutChangeListener
        if (listener != null) {
            foldableLayoutChangeListener = null
            foldableObservedWebView?.removeOnLayoutChangeListener(listener)
            foldableObservedDecorView?.removeOnLayoutChangeListener(listener)
            foldableObservedWebView = null
            foldableObservedDecorView = null
        }
        foldablePostureCoordinator.onListenerStopped()
    }

    private fun resolveFoldableTargetView(): View? {
        val webView = bridge?.webView
        return if (webView != null && webView.width > 0 && webView.height > 0) {
            webView
        } else {
            window?.decorView
        }
    }

    private fun reprojectFoldablePosture() {
        val targetView = resolveFoldableTargetView()
        val targetWidth = targetView?.width ?: 0
        val targetHeight = targetView?.height ?: 0
        val loc = IntArray(2)
        targetView?.getLocationInWindow(loc)
        val density = resources.displayMetrics.density
        foldablePostureCoordinator.onLayoutMetricsChanged(
            leftInWindowPx = loc[0],
            topInWindowPx = loc[1],
            widthPx = targetWidth,
            heightPx = targetHeight,
            density = density,
        )?.let { next ->
            pushFoldablePostureStateToWebView(next)
        }
    }

    private fun handleWindowLayoutInfo(layoutInfo: WindowLayoutInfo) {
        val targetView = resolveFoldableTargetView()
        val targetWidth = targetView?.width ?: 0
        val targetHeight = targetView?.height ?: 0
        val loc = IntArray(2)
        targetView?.getLocationInWindow(loc)
        val density = resources.displayMetrics.density

        val samples = layoutInfo.displayFeatures
            .filterIsInstance<FoldingFeature>()
            .map { feature ->
                val bounds = feature.bounds
                FoldFeatureSample(
                    leftPx = bounds.left,
                    topPx = bounds.top,
                    rightPx = bounds.right,
                    bottomPx = bounds.bottom,
                    state = if (feature.state == FoldingFeature.State.HALF_OPENED) {
                        FoldFeatureState.HALF_OPENED
                    } else {
                        FoldFeatureState.FLAT
                    },
                    orientation = when (feature.orientation) {
                        FoldingFeature.Orientation.HORIZONTAL -> FoldOrientation.HORIZONTAL
                        FoldingFeature.Orientation.VERTICAL -> FoldOrientation.VERTICAL
                        else -> FoldOrientation.NONE
                    },
                    isSeparating = feature.isSeparating,
                    occlusionType = if (feature.occlusionType == FoldingFeature.OcclusionType.FULL) {
                        FoldOcclusionType.FULL
                    } else {
                        FoldOcclusionType.NONE
                    },
                )
            }

        foldablePostureCoordinator.onFeaturesChanged(
            features = samples,
            leftInWindowPx = loc[0],
            topInWindowPx = loc[1],
            widthPx = targetWidth,
            heightPx = targetHeight,
            density = density,
        )?.let { next ->
            pushFoldablePostureStateToWebView(next)
        }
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
        applyWebViewRendererPriority(webView)
        bridge.webViewClient = FoliaBridgeWebViewClient(
            bridge = bridge,
            neteaseBridge = neteaseBridge,
            sourceHttpProxy = coverSourceProxy,
            localMediaProxy = localMediaProxy,
            localCoverStore = localCoverStore,
            sdkIntProvider = sdkIntProvider,
            onPageReloadStarted = {
                handlePageReloadStarted()
            },
            onPageCommitVisibleCallback = {
                splashHoldController.markWebViewReady()
            },
            onPageReady = {
                webViewPageLoaded = true
                splashHoldController.markWebViewReady()
                systemBarsTracker.markPageReloaded()
                systemBarsTracker.consumePendingSync()?.let { pushSystemBarsStateToWebView(it) }
                foldablePostureCoordinator.markPageReloaded()
                reprojectFoldablePosture()
                foldablePostureCoordinator.consumePendingSync()?.let { pushFoldablePostureStateToWebView(it) }
                flushPendingSharedContentToWebView()
                flushPendingExternalIntentToWebView()
            },
        )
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

    internal fun areNotificationsUsable(
        runtimePermissionGranted: Boolean = hasNotificationPermission(),
    ): Boolean {
        notificationAvailabilityChecker?.let { return it.invoke() }
        if (!runtimePermissionGranted) {
            return false
        }
        val pkgName = runCatching { packageName }.getOrDefault("")
        val snapshot = AndroidSystemHealthEvaluator(
            sdkIntProvider = sdkIntProvider,
            probe = AndroidSystemHealthProbe(this, sdkIntProvider),
        ).evaluate(pkgName)
        return snapshot.notificationsEnabled && !snapshot.mediaChannelMuted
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
                    ?: run {
                        val pkgName = runCatching { packageName }.getOrDefault("")
                        val snapshot = AndroidSystemHealthEvaluator(
                            sdkIntProvider = sdkIntProvider,
                            probe = AndroidSystemHealthProbe(this, sdkIntProvider),
                        ).evaluate(pkgName)
                        snapshot.notificationsEnabled && !snapshot.mediaChannelMuted
                    }
                lastNotificationsUsable = appAndChannelUsable
                if (appAndChannelUsable) {
                    (notificationRepostHandler ?: MediaPlaybackService::repostNotificationAfterPermissionGrant).invoke()
                }
            } else {
                lastNotificationsUsable = false
            }
        }
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        MainActivityWindowResyncCoordinator.resyncOnWindowOrConfigChange(
            uiMode = newConfig.uiMode,
            initialMultiWindow = isInMultiWindowMode,
            latestMultiWindowProvider = { isInMultiWindowMode },
            clearGestureExclusionRects = ::clearGestureExclusionRects,
            handleUiModeConfigurationChange = ::handleUiModeConfigurationChange,
            notifyActiveLoginDialog = {
                notifyActiveLoginDialogOfHostConfigChange(
                    newConfig = newConfig,
                    multiWindowMode = isInMultiWindowMode,
                )
            },
            applyImmersiveForMultiWindow = { multiWindow ->
                applyImmersiveToWindow(resolveEffectiveImmersive(multiWindow))
            },
            applyNativeSurfaceBackground = ::applyNativeSurfaceBackground,
            requestApplyInsets = { ViewCompat.requestApplyInsets(window.decorView) },
            postToNextFrame = { task -> window.decorView.post(task) },
            dispatchGestureExclusionResyncToWebView = ::dispatchGestureExclusionResyncToWebView,
            reprojectFoldablePosture = ::reprojectFoldablePosture,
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
        MainActivityWindowResyncCoordinator.resyncOnWindowOrConfigChange(
            uiMode = newConfig.uiMode,
            initialMultiWindow = isInMultiWindowMode,
            latestMultiWindowProvider = { this.isInMultiWindowMode },
            clearGestureExclusionRects = ::clearGestureExclusionRects,
            handleUiModeConfigurationChange = ::handleUiModeConfigurationChange,
            notifyActiveLoginDialog = {
                notifyActiveLoginDialogOfHostConfigChange(
                    newConfig = newConfig,
                    multiWindowMode = isInMultiWindowMode,
                )
            },
            applyImmersiveForMultiWindow = { multiWindow ->
                applyImmersiveToWindow(resolveEffectiveImmersive(multiWindow))
                syncMultiWindowSystemBarsState(multiWindow)
            },
            applyNativeSurfaceBackground = ::applyNativeSurfaceBackground,
            requestApplyInsets = { ViewCompat.requestApplyInsets(window.decorView) },
            postToNextFrame = { task -> window.decorView.post(task) },
            dispatchGestureExclusionResyncToWebView = ::dispatchGestureExclusionResyncToWebView,
            reprojectFoldablePosture = ::reprojectFoldablePosture,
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
        syncSystemThemeWithCurrentOsUiMode(applyWindowAppearance = false)
        applySystemBarAppearanceToWindow()
        checkAndRepostNotificationOnResume()
        refreshNetworkPolicyOnResume()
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

    override fun onStart() {
        super.onStart()
        appInForeground.set(true)
        bridge?.webView?.resumeTimers()
        FoliaAndroidPlugin.activeInstance?.emitBackgroundState(false)
        if (resolveEffectiveImmersive()) {
            applyImmersiveToWindow(true)
        } else {
            applySystemBarAppearanceToWindow()
        }
        systemBarsTracker.consumePendingSync()?.let { pushSystemBarsStateToWebView(it) }
        registerFoldablePostureListener()
        foldablePostureCoordinator.consumePendingSync()?.let { pushFoldablePostureStateToWebView(it) }
    }

    override fun onStop() {
        appInForeground.set(false)
        unregisterFoldablePostureListener()
        MediaPlaybackService.ensureForegroundForBackground()
        FoliaAndroidPlugin.activeInstance?.emitBackgroundState(true)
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

    private fun readActiveNetworkMetered(cm: ConnectivityManager): Boolean = try {
        cm.isActiveNetworkMetered
    } catch (_: Exception) {
        false
    }

    private fun readDataSaverRestricted(cm: ConnectivityManager): Boolean {
        if (!isAtLeastSdk(Build.VERSION_CODES.N, sdkIntProvider)) {
            return false
        }
        return try {
            NetworkTransitionTracker.isDataSaverRestricted(cm.restrictBackgroundStatus)
        } catch (_: Exception) {
            false
        }
    }

    private fun refreshNetworkPolicyOnResume() {
        refreshNetworkPolicy(MainActivityNetworkPolicyCoordinator.REASON_RESUME_POLICY)
    }

    private fun refreshNetworkPolicy(reason: String) {
        val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return
        val dataSaver = readDataSaverRestricted(cm)
        val decision = MainActivityNetworkPolicyCoordinator.refreshPolicy(
            tracker = networkTracker,
            dataSaver = dataSaver,
            resolveConnectedMetered = {
                val activeNetwork = try {
                    cm.activeNetwork
                } catch (_: Exception) {
                    null
                }
                val activeCapabilities = try {
                    activeNetwork?.let { cm.getNetworkCapabilities(it) }
                } catch (_: Exception) {
                    null
                }
                NetworkTransitionTracker.resolveMetered(activeCapabilities, readActiveNetworkMetered(cm))
            },
            reason = reason,
        )
        if (decision != null) {
            applyNetworkDecision(decision)
        }
    }

    private fun registerDataSaverReceiver() {
        if (dataSaverReceiver != null) return
        if (!MainActivityNetworkPolicyCoordinator.shouldRegisterDataSaverReceiver(sdkIntProvider)) {
            return
        }
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(context: Context?, intent: Intent?) {
                val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return
                val decision = MainActivityNetworkPolicyCoordinator.handleDataSaverBroadcast(
                    action = intent?.action,
                    expectedAction = ConnectivityManager.ACTION_RESTRICT_BACKGROUND_CHANGED,
                    tracker = networkTracker,
                    dataSaver = readDataSaverRestricted(cm),
                    resolveConnectedMetered = {
                        val activeNetwork = try {
                            cm.activeNetwork
                        } catch (_: Exception) {
                            null
                        }
                        val activeCapabilities = try {
                            activeNetwork?.let { cm.getNetworkCapabilities(it) }
                        } catch (_: Exception) {
                            null
                        }
                        NetworkTransitionTracker.resolveMetered(activeCapabilities, readActiveNetworkMetered(cm))
                    },
                )
                if (decision != null) {
                    applyNetworkDecision(decision)
                }
            }
        }
        try {
            ContextCompat.registerReceiver(
                this,
                receiver,
                IntentFilter(ConnectivityManager.ACTION_RESTRICT_BACKGROUND_CHANGED),
                ContextCompat.RECEIVER_NOT_EXPORTED,
            )
            dataSaverReceiver = receiver
        } catch (_: Exception) {
            dataSaverReceiver = null
        }
    }

    private fun unregisterDataSaverReceiver() {
        val receiver = dataSaverReceiver ?: return
        dataSaverReceiver = null
        try {
            unregisterReceiver(receiver)
        } catch (_: Exception) {
            // Ignore cleanup errors on shutdown.
        }
    }

    private fun registerNetworkCallback() {
        val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return
        val activeNetwork = try {
            cm.activeNetwork
        } catch (_: Exception) {
            null
        }
        val activeCapabilities = try {
            activeNetwork?.let { cm.getNetworkCapabilities(it) }
        } catch (_: Exception) {
            null
        }
        val (connected, validated, transport) = NetworkTransitionTracker.classifyCapabilities(activeCapabilities)
        val initialMetered = if (connected) {
            NetworkTransitionTracker.resolveMetered(activeCapabilities, readActiveNetworkMetered(cm))
        } else {
            false
        }
        val initialDataSaver = readDataSaverRestricted(cm)
        val initialHandle = activeNetwork?.networkHandle ?: 0L
        networkTracker.onNetworkState(
            connected = connected,
            validated = validated,
            transport = transport,
            networkHandle = initialHandle,
            reason = "initial",
            metered = initialMetered,
            dataSaver = initialDataSaver,
        )

        val callback = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) {
                val caps = try {
                    cm.getNetworkCapabilities(network)
                } catch (_: Exception) {
                    null
                }
                val (isConn, isVal, kind) = NetworkTransitionTracker.classifyCapabilities(caps)
                val effectiveConnected = isConn || caps == null
                val metered = if (effectiveConnected) {
                    NetworkTransitionTracker.resolveMetered(caps, readActiveNetworkMetered(cm))
                } else {
                    false
                }
                val dataSaver = readDataSaverRestricted(cm)
                applyNetworkDecision(
                    networkTracker.onNetworkState(
                        connected = effectiveConnected,
                        validated = isVal,
                        transport = if (isConn) kind else NetworkTransportKind.OTHER,
                        networkHandle = network.networkHandle,
                        reason = "available",
                        metered = metered,
                        dataSaver = dataSaver,
                    ),
                )
            }

            override fun onCapabilitiesChanged(network: Network, networkCapabilities: NetworkCapabilities) {
                val (isConn, isVal, kind) = NetworkTransitionTracker.classifyCapabilities(networkCapabilities)
                val metered = if (isConn) {
                    NetworkTransitionTracker.resolveMetered(networkCapabilities, readActiveNetworkMetered(cm))
                } else {
                    false
                }
                val dataSaver = readDataSaverRestricted(cm)
                applyNetworkDecision(
                    networkTracker.onNetworkState(
                        connected = isConn,
                        validated = isVal,
                        transport = kind,
                        networkHandle = network.networkHandle,
                        reason = "capabilities",
                        metered = metered,
                        dataSaver = dataSaver,
                    ),
                )
            }

            override fun onLost(network: Network) {
                applyNetworkDecision(
                    networkTracker.onNetworkLost(
                        lostNetworkHandle = network.networkHandle,
                        reason = "lost",
                        dataSaver = readDataSaverRestricted(cm),
                    ),
                )
            }
        }

        try {
            cm.registerDefaultNetworkCallback(callback)
            networkCallback = callback
        } catch (_: Exception) {
            networkCallback = null
        }
    }

    private fun unregisterNetworkCallback() {
        val callback = networkCallback ?: return
        networkCallback = null
        val cm = getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return
        try {
            cm.unregisterNetworkCallback(callback)
        } catch (_: Exception) {
            // Ignore cleanup errors on shutdown.
        }
    }

    private fun applyNetworkDecision(decision: NetworkTransitionDecision) {
        if (decision.shouldAbortActiveStreams && coverSourceProxyInitialized.get()) {
            coverSourceProxy.onNetworkTransition(
                activeNetworkHandle = decision.snapshot.networkHandle,
                abortDispatcher = { abortTask ->
                    try {
                        FoliaHttpClients.dispatcher.executorService.execute(abortTask)
                    } catch (_: Exception) {
                        abortTask.run()
                    }
                },
            )
        }
        if (decision.shouldEvictConnections) {
            try {
                FoliaHttpClients.dispatcher.executorService.execute {
                    FoliaHttpClients.evictIdleConnections()
                }
            } catch (_: Exception) {
                // Ignore if executor is shutting down.
            }
        }
        if (decision.shouldNotifyWeb) {
            FoliaAndroidPlugin.activeInstance?.emitNetworkState(decision.snapshot)
        }
    }

    override fun onDestroy() {
        unregisterDataSaverReceiver()
        unregisterNetworkCallback()
        externalAudioStagingExecutor.shutdownNow()
        MainActivityLifecycleCleanup.handleDestroy(
            cancelScopedRequests = { FoliaHttpClients.cancelByTag(httpScopeTag) },
            closeNeteaseBridge = { neteaseBridge.close() },
            dismissLoginDialog = { SourceWebViewLoginDialog.dismissForHost(this) },
        )
        super.onDestroy()
    }
}
