package top.izuna.foliamajor.android

import android.app.Activity
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.ClipDescription
import android.content.ClipboardManager
import android.content.ComponentCallbacks2
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.PersistableBundle
import android.provider.Settings
import android.view.WindowManager
import androidx.activity.result.ActivityResult
import androidx.core.content.FileProvider
import androidx.core.view.WindowInsetsControllerCompat
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin
import org.json.JSONObject
import top.izuna.foliamajor.android.ai.AiCredentialStatus
import top.izuna.foliamajor.android.ai.AiProxyRequest
import top.izuna.foliamajor.android.ai.AndroidAiHttpProxy
import top.izuna.foliamajor.android.ai.AndroidKeystoreSecretStore
import top.izuna.foliamajor.android.local.AndroidLocalLibraryHelper
import top.izuna.foliamajor.android.local.AndroidSafLocalLibrary
import top.izuna.foliamajor.android.local.ExternalAudioStagingStore
import top.izuna.foliamajor.android.local.SafLocalLibraryClient
import top.izuna.foliamajor.android.media.AudioInterruptionEvent
import top.izuna.foliamajor.android.media.MediaPlaybackService
import top.izuna.foliamajor.android.media.MediaPlaybackStateSnapshot
import top.izuna.foliamajor.android.media.RecentPlaybackStore
import top.izuna.foliamajor.android.media.RecentPlaybackTrack
import top.izuna.foliamajor.android.media.VoiceSearchQueryResolver
import top.izuna.foliamajor.android.source.AndroidSourceHttpProxy
import top.izuna.foliamajor.android.source.AndroidSourceSecretStore
import top.izuna.foliamajor.android.source.CustomTabsLauncher
import top.izuna.foliamajor.android.source.DetectedVerificationLink
import top.izuna.foliamajor.android.source.SoundCloudOAuthConfig
import top.izuna.foliamajor.android.source.BrowserLaunchResult
import top.izuna.foliamajor.android.source.SoundCloudOAuthExchangeResult
import top.izuna.foliamajor.android.source.SoundCloudOAuthManager
import top.izuna.foliamajor.android.source.SourceCredentialStatus
import top.izuna.foliamajor.android.source.SourceExternalAppRegistry
import top.izuna.foliamajor.android.source.SourceProxyRequest
import top.izuna.foliamajor.android.source.SourceWebViewLoginDialog
import java.io.File
import java.util.Locale
import java.util.concurrent.CancellationException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.ExecutorService
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.ThreadFactory
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong

/**
 * Native Capacitor bridge exposing Android 14 Foreground MediaPlaybackService controls,
 * true immersive fullscreen system-bar control, live safe-area inset queries/events,
 * keep-screen-on toggle, background lifecycle events, and non-destructive moveTaskToBack navigation.
 */
@CapacitorPlugin(name = "FoliaAndroid")
class FoliaAndroidPlugin : Plugin() {

    companion object {
        const val MEDIA_ACTION_BROWSER_EVENT = "folia-android-media-action"
        const val AUDIO_INTERRUPTION_BROWSER_EVENT = "folia-android-audio-interruption"
        const val NETWORK_CHANGED_BROWSER_EVENT = "folia-android-network-changed"
        const val BACKGROUND_BROWSER_EVENT = "folia-android-background"
        const val SOURCE_AUTH_CHANGED_BROWSER_EVENT = "folia-android-source-auth-changed"
        const val LOCAL_SCAN_PROGRESS_BROWSER_EVENT = "folia-android-local-scan-progress"
        const val SYSTEM_THEME_CHANGED_BROWSER_EVENT = SystemThemeStateTracker.WEB_EVENT_NAME
        const val EXTERNAL_INTENT_BROWSER_EVENT = IncomingIntentParser.WEB_EVENT_NAME

        @Volatile
        var activeInstance: FoliaAndroidPlugin? = null

        internal fun resetActiveMediaBridgeForPageReload() {
            val active = activeInstance
            if (active != null) {
                active.resetMediaBridgeForPageReload()
            } else {
                MediaPlaybackService.onFrontendBridgeDetached()
            }
        }

        internal fun resetActiveStagedExportForPageReload() {
            activeInstance?.resetStagedExportForPageReload()
        }

        private val mediaActionSeq = AtomicLong(0L)
        private val sourceAuthChangedSeq = AtomicLong(0L)
        private val activeExternalAudioLock = Any()
        private var activeExternalAudioId: String? = null
        private val activeExternalAudioQueueIds = LinkedHashSet<String>()
        internal const val MAX_PROTECTED_EXTERNAL_AUDIO_IDS: Int = ExternalAudioStagingStore.DEFAULT_MAX_FILE_COUNT

        internal fun setActiveExternalAudioId(stagedId: String?) {
            val normalized = stagedId?.takeIf { AndroidLocalLibraryHelper.isValidStagedExternalAudioId(it) }
            synchronized(activeExternalAudioLock) {
                activeExternalAudioId = normalized
                if (normalized == null) {
                    activeExternalAudioQueueIds.clear()
                } else if (normalized !in activeExternalAudioQueueIds) {
                    activeExternalAudioQueueIds.clear()
                    activeExternalAudioQueueIds.add(normalized)
                }
            }
        }

        internal fun setActiveExternalAudioIds(stagedIds: Collection<String>) {
            val normalized = LinkedHashSet<String>()
            for (id in stagedIds) {
                if (normalized.size >= MAX_PROTECTED_EXTERNAL_AUDIO_IDS) break
                if (AndroidLocalLibraryHelper.isValidStagedExternalAudioId(id)) {
                    normalized.add(id)
                }
            }
            synchronized(activeExternalAudioLock) {
                activeExternalAudioQueueIds.clear()
                activeExternalAudioQueueIds.addAll(normalized)
                activeExternalAudioId = normalized.firstOrNull()
            }
        }

        internal fun updateActiveExternalAudioFromMediaState(
            activeMediaId: String?,
            queueMediaIds: Collection<String>,
            queueProvided: Boolean = true,
        ) {
            val activeId = ExternalAudioStagingStore.extractStagedIdFromMediaId(activeMediaId)
            val queueIds = LinkedHashSet<String>()
            if (queueProvided) {
                for (mediaId in queueMediaIds) {
                    val stagedId = ExternalAudioStagingStore.extractStagedIdFromMediaId(mediaId) ?: continue
                    queueIds.add(stagedId)
                    if (queueIds.size >= MAX_PROTECTED_EXTERNAL_AUDIO_IDS) break
                }
            }
            synchronized(activeExternalAudioLock) {
                if (!queueProvided) {
                    activeExternalAudioId = activeId
                    if (activeId != null && activeExternalAudioQueueIds.size < MAX_PROTECTED_EXTERNAL_AUDIO_IDS) {
                        activeExternalAudioQueueIds.add(activeId)
                    }
                    return
                }
                if (activeId == null && queueIds.isEmpty()) {
                    activeExternalAudioId = null
                    activeExternalAudioQueueIds.clear()
                    return
                }
                activeExternalAudioId = activeId
                val overlapsExistingBatch = (activeId != null && activeId in activeExternalAudioQueueIds) ||
                    queueIds.any { it in activeExternalAudioQueueIds }
                val merged = LinkedHashSet<String>()
                if (activeId != null) {
                    merged.add(activeId)
                }
                for (id in queueIds) {
                    if (merged.size >= MAX_PROTECTED_EXTERNAL_AUDIO_IDS) break
                    merged.add(id)
                }
                if (overlapsExistingBatch) {
                    for (existingId in activeExternalAudioQueueIds) {
                        if (merged.size >= MAX_PROTECTED_EXTERNAL_AUDIO_IDS) break
                        merged.add(existingId)
                    }
                }
                activeExternalAudioQueueIds.clear()
                activeExternalAudioQueueIds.addAll(merged)
            }
        }

        internal fun clearActiveExternalAudioIds() {
            synchronized(activeExternalAudioLock) {
                activeExternalAudioId = null
                activeExternalAudioQueueIds.clear()
            }
        }

        internal fun activeExternalAudioIdsSnapshot(): Set<String> = synchronized(activeExternalAudioLock) {
            if (activeExternalAudioQueueIds.isEmpty()) {
                activeExternalAudioId?.let { setOf(it) } ?: emptySet()
            } else {
                val snapshot = LinkedHashSet<String>(activeExternalAudioQueueIds.size + 1)
                activeExternalAudioId?.let { snapshot.add(it) }
                for (id in activeExternalAudioQueueIds) {
                    if (snapshot.size >= MAX_PROTECTED_EXTERNAL_AUDIO_IDS) break
                    snapshot.add(id)
                }
                snapshot
            }
        }

        private val CHROMIUM_WEBVIEW_CACHE_DIRS = setOf(
            "webview",
            "org.chromium.android_webview",
            "cache",
            "code cache",
            "gpucache",
            "grshadercache",
            "graphitedawncache",
            "shadercache",
        )

        internal fun isChromiumWebViewCacheDirectory(entry: File): Boolean {
            if (!entry.isDirectory) return false
            val normalized = entry.name.trim().lowercase(Locale.US)
            return normalized in CHROMIUM_WEBVIEW_CACHE_DIRS || normalized.startsWith("org.chromium.")
        }

        internal fun isProtectedCacheDirectory(entry: File): Boolean {
            if (!entry.isDirectory) return false
            if (isChromiumWebViewCacheDirectory(entry)) return true
            val normalized = entry.name.trim().lowercase(Locale.US)
            return normalized == FoliaHttpClients.COVER_CACHE_DIR_NAME.lowercase(Locale.US)
        }

        internal fun clearAppOwnedCacheDirectory(
            cacheDir: File?,
            activePendingExportIds: Set<String> = emptySet(),
            activeExternalAudioIds: Set<String> = emptySet(),
            nowMs: Long = System.currentTimeMillis(),
            shareProtectionWindowMs: Long = AndroidFileExportHelper.SHARE_PROTECTION_WINDOW_MS,
        ) {
            if (cacheDir == null || !cacheDir.exists()) return
            cacheDir.listFiles()?.forEach { child ->
                if (isProtectedCacheDirectory(child)) {
                    return@forEach
                }
                if (child.isDirectory && child.name == AndroidFileExportHelper.EXPORT_CACHE_SUBDIR) {
                    AndroidFileExportHelper.cleanExportCacheForNativeClear(
                        cacheDir = cacheDir,
                        activePendingExportIds = activePendingExportIds,
                        nowMs = nowMs,
                        shareProtectionWindowMs = shareProtectionWindowMs,
                    )
                } else if (child.isDirectory && child.name == ExternalAudioStagingStore.STAGING_CACHE_SUBDIR) {
                    ExternalAudioStagingStore.cleanStagingCacheForNativeClear(
                        cacheDir = cacheDir,
                        protectedIds = activeExternalAudioIds,
                    )
                } else {
                    child.deleteRecursively()
                }
            }
        }

        internal data class ShareExportLaunchSpec(
            val fileName: String,
            val mimeType: String,
            val contentUriString: String,
            val clipDataLabel: String,
            val clipDataUriString: String,
            val sendIntentFlags: Int,
            val chooserFlags: Int,
            val useHostActivityContext: Boolean,
        )

        internal fun resolveShareExportLaunchSpec(
            fileName: String,
            mimeType: String,
            contentUriString: String,
            hasActivity: Boolean,
            activityIsFinishing: Boolean = false,
            activityIsDestroyed: Boolean = false,
        ): ShareExportLaunchSpec {
            val useHostActivity = hasActivity && !activityIsFinishing && !activityIsDestroyed
            val sendFlags = Intent.FLAG_GRANT_READ_URI_PERMISSION
            val chooserFlags = if (useHostActivity) {
                Intent.FLAG_GRANT_READ_URI_PERMISSION
            } else {
                Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK
            }
            return ShareExportLaunchSpec(
                fileName = fileName,
                mimeType = mimeType,
                contentUriString = contentUriString,
                clipDataLabel = fileName,
                clipDataUriString = contentUriString,
                sendIntentFlags = sendFlags,
                chooserFlags = chooserFlags,
                useHostActivityContext = useHostActivity,
            )
        }

        internal fun buildShareExportChooserIntent(
            contentUri: Uri,
            spec: ShareExportLaunchSpec,
        ): Intent {
            val sendIntent = Intent(Intent.ACTION_SEND).apply {
                type = spec.mimeType
                putExtra(Intent.EXTRA_STREAM, contentUri)
                putExtra(Intent.EXTRA_TITLE, spec.fileName)
                clipData = ClipData.newRawUri(spec.clipDataLabel, contentUri)
                addFlags(spec.sendIntentFlags)
            }
            return Intent.createChooser(sendIntent, spec.fileName).apply {
                clipData = ClipData.newRawUri(spec.clipDataLabel, contentUri)
                addFlags(spec.chooserFlags)
            }
        }

        internal fun nextMediaActionSeq(): Long = mediaActionSeq.incrementAndGet()

        internal fun nextSourceAuthChangedSeq(): Long = sourceAuthChangedSeq.incrementAndGet()

        internal fun buildMediaActionDispatchScript(
            seq: Long,
            action: String,
            positionMs: Long?,
            closeGeneration: Long? = null,
            mediaId: String? = null,
            query: String? = null,
            mediaFocus: String? = null,
            title: String? = null,
            artist: String? = null,
            album: String? = null,
            repeatMode: String? = null,
            shuffleMode: String? = null,
        ): String {
            val detail = JSONObject().apply {
                put("seq", seq)
                put("action", action)
                if (positionMs != null) put("positionMs", positionMs)
                if (closeGeneration != null) put("closeGeneration", closeGeneration)
                if (!mediaId.isNullOrBlank()) put("mediaId", mediaId)
                if (!query.isNullOrBlank()) put("query", query)
                if (!mediaFocus.isNullOrBlank()) put("mediaFocus", mediaFocus)
                if (!title.isNullOrBlank()) put("title", title)
                if (!artist.isNullOrBlank()) put("artist", artist)
                if (!album.isNullOrBlank()) put("album", album)
                if (!repeatMode.isNullOrBlank()) put("repeatMode", repeatMode)
                if (!shuffleMode.isNullOrBlank()) put("shuffleMode", shuffleMode)
            }
            return "(function(){window.dispatchEvent(new CustomEvent('$MEDIA_ACTION_BROWSER_EVENT',{detail:$detail}));})();"
        }

        internal fun buildBackgroundStateDispatchScript(isBackground: Boolean): String {
            val detail = JSONObject().apply {
                put("background", isBackground)
            }
            return "(function(){window.dispatchEvent(new CustomEvent('$BACKGROUND_BROWSER_EVENT',{detail:$detail}));})();"
        }

        internal fun buildAudioInterruptionDispatchScript(event: AudioInterruptionEvent): String {
            val detail = JSONObject().apply {
                put("seq", event.seq)
                put("serviceGeneration", event.serviceGeneration)
                put("active", event.active)
                put("phase", event.phase.wireValue)
                put("kind", event.kind.wireValue)
                put("audioMode", event.audioMode)
                put("timestampMs", event.timestampMs)
            }
            return "(function(){window.dispatchEvent(new CustomEvent('$AUDIO_INTERRUPTION_BROWSER_EVENT',{detail:$detail}));})();"
        }

        internal fun buildNetworkStateDispatchScript(snapshot: NetworkSnapshot): String {
            val detail = JSONObject().apply {
                put("seq", snapshot.seq)
                put("connected", snapshot.connected)
                put("validated", snapshot.validated)
                put("transport", snapshot.transport.wireValue)
                put("metered", snapshot.metered)
                put("dataSaver", snapshot.dataSaver)
                put("networkHandle", snapshot.networkHandle.toString())
                put("generation", snapshot.generation)
                put("reason", snapshot.reason)
            }
            return "(function(){window.dispatchEvent(new CustomEvent('$NETWORK_CHANGED_BROWSER_EVENT',{detail:$detail}));})();"
        }

        internal fun buildSourceAuthChangedDispatchScript(
            sourceId: String,
            authenticated: Boolean,
            seq: Long? = null,
        ): String {
            val detail = JSONObject().apply {
                put("sourceId", sourceId)
                put("authenticated", authenticated)
                if (seq != null) put("seq", seq)
            }
            return "(function(){window.dispatchEvent(new CustomEvent('$SOURCE_AUTH_CHANGED_BROWSER_EVENT',{detail:$detail}));})();"
        }
        internal fun createBoundedExecutor(
            namePrefix: String,
            corePoolSize: Int,
            maxPoolSize: Int,
            queueCapacity: Int = 64,
        ): ThreadPoolExecutor {
            val threadSeq = AtomicInteger(0)
            return ThreadPoolExecutor(
                corePoolSize,
                maxPoolSize,
                30L,
                TimeUnit.SECONDS,
                LinkedBlockingQueue(queueCapacity),
                ThreadFactory { runnable ->
                    Thread(runnable, "$namePrefix-${threadSeq.incrementAndGet()}").apply {
                        isDaemon = true
                    }
                },
            ).apply {
                allowCoreThreadTimeOut(true)
            }
        }

        private val exportCleanupExecutor: ThreadPoolExecutor = createBoundedExecutor(
            namePrefix = "folia-export-cleanup",
            corePoolSize = 1,
            maxPoolSize = 1,
            queueCapacity = 16,
        )

        internal fun shouldIgnoreSoundCloudOAuthCallbackResult(
            result: SoundCloudOAuthExchangeResult,
        ): Boolean =
            result is SoundCloudOAuthExchangeResult.Failure &&
                (result.code == "invalid-callback" || result.code == "state-mismatch")

        internal fun buildLocalScanProgressDispatchScript(
            active: Boolean,
            folderName: String,
            completedSongs: Int,
            totalSongs: Int,
        ): String {
            val detail = JSONObject().apply {
                put("active", active)
                put("folderName", folderName)
                put("completedSongs", completedSongs)
                put("totalSongs", totalSongs)
            }
            return "(function(){window.dispatchEvent(new CustomEvent('$LOCAL_SCAN_PROGRESS_BROWSER_EVENT',{detail:$detail}));})();"
        }

        internal fun parseCssExclusionRects(rawArray: JSArray?): List<CssExclusionRect> {
            if (rawArray == null || rawArray.length() == 0) return emptyList()
            val parsed = ArrayList<CssExclusionRect>(rawArray.length())
            for (i in 0 until rawArray.length()) {
                val item = rawArray.optJSONObject(i) ?: continue
                val left = item.optDouble("left", Double.NaN)
                val top = item.optDouble("top", Double.NaN)
                val right = item.optDouble("right", Double.NaN)
                val bottom = item.optDouble("bottom", Double.NaN)
                if (!left.isFinite() || !top.isFinite() || !right.isFinite() || !bottom.isFinite()) {
                    continue
                }
                val priority = item.optInt("priority", 0)
                parsed.add(
                    CssExclusionRect(
                        left = left,
                        top = top,
                        right = right,
                        bottom = bottom,
                        priority = priority,
                    ),
                )
            }
            return parsed
        }
    }

    private val mainHandler = Handler(Looper.getMainLooper())
    internal val isDestroyed = AtomicBoolean(false)
    private val httpScopeTag = Any()

    internal val aiExecutor: ThreadPoolExecutor = createBoundedExecutor(
        namePrefix = "folia-plugin-net",
        corePoolSize = 2,
        maxPoolSize = 6,
        queueCapacity = 64,
    )
    internal val pluginIoExecutor: ThreadPoolExecutor = createBoundedExecutor(
        namePrefix = "folia-plugin-io",
        corePoolSize = 2,
        maxPoolSize = 4,
        queueCapacity = 64,
    )
    internal val stagedExportExecutor: ThreadPoolExecutor = createBoundedExecutor(
        namePrefix = "folia-plugin-export",
        corePoolSize = 1,
        maxPoolSize = 2,
        queueCapacity = 8,
    )

    internal enum class SoundCloudOAuthPhase {
        IDLE,
        AWAITING_CALLBACK,
        EXCHANGING_TOKEN,
    }

    internal var aiSecretStoreOverride: AndroidKeystoreSecretStore? = null
    internal var sourceSecretStoreOverride: AndroidSourceSecretStore? = null
    internal var aiHttpProxyOverride: AndroidAiHttpProxy? = null
    internal var sourceHttpProxyOverride: AndroidSourceHttpProxy? = null
    internal var sdkIntProvider: SdkIntProvider = DEFAULT_SDK_INT_PROVIDER
    internal var settingsIntentFactory: (String) -> Intent = { action -> Intent(action) }
    internal var clipboardPrimaryClipSetter: ((ClipData) -> Unit)? = null
    internal var clipDataFactory: (String, String) -> ClipData = { label, text ->
        ClipData.newPlainText(label, text)
    }
    internal var sensitiveBundleFactory: () -> PersistableBundle = { PersistableBundle() }
    internal var safLocalLibraryOverride: SafLocalLibraryClient? = null
    internal var soundCloudOAuthManagerOverride: SoundCloudOAuthManager? = null
    internal var mainThreadPosterOverride: ((Runnable) -> Unit)? = null
    internal var mainThreadDelayedPosterOverride: ((Runnable, Long) -> Unit)? = null
    internal var mainThreadRemoveCallbackOverride: ((Runnable) -> Unit)? = null
    internal var mainThreadClearOverride: (() -> Unit)? = null
    internal var isOnMainThreadOverride: (() -> Boolean)? = null
    internal var isChangingConfigurationsOverride: (() -> Boolean)? = null
    internal var cacheDirOverride: (() -> File?)? = null
    internal var exportCleanupSubmitOverride: ((Runnable) -> Unit)? = null
    internal var clockMsOverride: (() -> Long)? = null
    internal var packageManagerOverride: PackageManager? = null
    internal var packageNameOverride: String? = null
    internal var packageInfoOverride: ((String) -> android.content.pm.PackageInfo)? = null
    internal var filesDirOverride: (() -> File?)? = null
    internal var startActivityOverride: ((Intent) -> Unit)? = null
    internal var startActivityForResultOverride: ((PluginCall, Intent, String) -> Unit)? = null
    internal var uriParserOverride: ((String) -> Uri?)? = null
    internal var externalUrlLauncherOverride: ((String) -> BrowserLaunchResult)? = null
    internal var clipboardReadOverride: (() -> String)? = null
    internal var clipboardWriteOverride: ((label: String, text: String, sensitive: Boolean) -> Unit)? = null
    internal var clearPolicyCookiesOverride: ((String) -> Unit)? = null
    internal var evictCoverCacheOverride: (() -> Unit)? = null
    internal var mediaStateDispatcherOverride: ((MediaPlaybackStateSnapshot) -> Unit)? = null
    internal var mediaClearDispatcherOverride: (() -> Unit)? = null
    internal var systemBarsStateOverride: (() -> SystemBarsState)? = null
    internal var setImmersiveModeOverride: ((Boolean, (SystemBarsState) -> Unit) -> Unit)? = null
    internal var setSystemBarAppearanceOverride: ((Boolean) -> Unit)? = null
    internal var keepScreenOnOverride: ((Boolean) -> Unit)? = null
    internal var moveTaskToBackOverride: (() -> Unit)? = null
    internal var setBackInterceptionEnabledOverride: ((Boolean) -> Unit)? = null
    internal var setGestureExclusionRectsOverride: ((List<CssExclusionRect>) -> Unit)? = null
    internal var webViewMemoryTrimOverride: (() -> Unit)? = null
    internal var getSystemThemeOverride: (() -> SystemThemeSnapshot)? = null
    internal var setNativeThemeOverride: ((String?) -> SystemThemeSnapshot)? = null
    internal var consumePendingExternalIntentOverride: (() -> ExternalIntentPayload?)? = null
    internal var systemHealthStatusOverride: (() -> AndroidSystemHealthSnapshot)? = null

    private val aiSecretStore: AndroidKeystoreSecretStore by lazy {
        AndroidKeystoreSecretStore.create(context)
    }
    private val aiHttpProxy: AndroidAiHttpProxy by lazy {
        AndroidAiHttpProxy(
            secretStore = resolveAiSecretStore(),
            baseClient = FoliaHttpClients.aiProxyClient(),
            requestTag = httpScopeTag,
        )
    }
    private val sourceSecretStore: AndroidSourceSecretStore by lazy {
        AndroidSourceSecretStore.create(context)
    }
    private val safLocalLibrary: AndroidSafLocalLibrary by lazy {
        AndroidSafLocalLibrary(context.applicationContext)
    }
    private val soundCloudOAuthManager: SoundCloudOAuthManager by lazy {
        SoundCloudOAuthManager.create(
            context = context,
            config = SoundCloudOAuthConfig(
                clientId = BuildConfig.SOUNDCLOUD_OAUTH_CLIENT_ID,
                clientSecret = BuildConfig.SOUNDCLOUD_OAUTH_CLIENT_SECRET,
                redirectUri = BuildConfig.SOUNDCLOUD_OAUTH_REDIRECT_URI,
            ),
            secretStore = resolveSourceSecretStore(),
            httpClient = FoliaHttpClients.soundCloudOAuthClient(),
            requestTag = httpScopeTag,
        )
    }
    private val sourceHttpProxy: AndroidSourceHttpProxy by lazy {
        AndroidSourceHttpProxy(
            secretStore = resolveSourceSecretStore(),
            baseClient = FoliaHttpClients.sourceApiClient(),
            authCookieResolver = { sourceId, failedToken ->
                if (sourceId.equals(SoundCloudOAuthManager.SOURCE_ID, ignoreCase = true)) {
                    soundCloudOAuthManager.refreshAndGetCookie(failedToken)
                } else {
                    null
                }
            },
            requestTag = httpScopeTag,
        )
    }

    private fun resolveAiSecretStore(): AndroidKeystoreSecretStore = aiSecretStoreOverride ?: aiSecretStore
    private fun resolveSourceSecretStore(): AndroidSourceSecretStore = sourceSecretStoreOverride ?: sourceSecretStore
    private fun resolveAiHttpProxy(): AndroidAiHttpProxy = aiHttpProxyOverride ?: aiHttpProxy
    private fun resolveSourceHttpProxy(): AndroidSourceHttpProxy = sourceHttpProxyOverride ?: sourceHttpProxy
    private fun resolveSafLocalLibrary(): SafLocalLibraryClient = safLocalLibraryOverride ?: safLocalLibrary
    private fun resolveSoundCloudOAuthManager(): SoundCloudOAuthManager = soundCloudOAuthManagerOverride ?: soundCloudOAuthManager
    private fun resolvePackageManager(): PackageManager = packageManagerOverride ?: context.packageManager
    private fun resolvePackageName(): String = packageNameOverride ?: context.packageName
    private fun currentTimeMs(): Long = clockMsOverride?.invoke() ?: System.currentTimeMillis()
    private fun isActivityChangingConfigurations(): Boolean =
        isChangingConfigurationsOverride?.invoke()
            ?: runCatching { bridge?.activity?.isChangingConfigurations == true }.getOrDefault(false)
    private fun resolveActivity(): Activity? = runCatching { bridge?.activity }.getOrNull()
    private fun resolveCacheDir(): File? =
        cacheDirOverride?.invoke() ?: runCatching { bridge?.context?.cacheDir ?: context.cacheDir }.getOrNull()
    private fun resolveFilesDir(): File? =
        filesDirOverride?.invoke() ?: runCatching { bridge?.context?.filesDir ?: context.filesDir }.getOrNull()
    private fun launchActivity(intent: Intent) {
        val override = startActivityOverride
        if (override != null) {
            override.invoke(intent)
        } else {
            context.startActivity(intent)
        }
    }
    private fun launchActivityForResult(call: PluginCall, intent: Intent, callbackName: String) {
        val override = startActivityForResultOverride
        if (override != null) {
            override.invoke(call, intent, callbackName)
        } else {
            startActivityForResult(call, intent, callbackName)
        }
    }

    private fun scheduleExportCacheCleanup(
        cacheDir: File,
        activePendingExportIds: Set<String>,
    ) {
        val task = Runnable {
            try {
                AndroidFileExportHelper.cleanupStaleExportFiles(
                    cacheDir = cacheDir,
                    activePendingExportIds = activePendingExportIds,
                )
            } catch (_: Exception) {
                // Best-effort background cleanup; never crash daemon worker.
            }
        }
        val override = exportCleanupSubmitOverride
        if (override != null) {
            override.invoke(task)
            return
        }
        try {
            exportCleanupExecutor.execute(task)
        } catch (_: RejectedExecutionException) {
            // Best-effort cleanup; ignore if queue is saturated.
        }
    }

    private fun isOnMainThread(): Boolean =
        isOnMainThreadOverride?.invoke() ?: run {
            val mainLooper = Looper.getMainLooper()
            mainLooper != null && Looper.myLooper() == mainLooper
        }

    private fun postToMainHandler(runnable: Runnable) {
        val override = mainThreadPosterOverride
        if (override != null) {
            override.invoke(runnable)
        } else {
            mainHandler.post(runnable)
        }
    }

    private fun postDelayedToMainHandler(runnable: Runnable, delayMs: Long) {
        val override = mainThreadDelayedPosterOverride
        if (override != null) {
            override.invoke(runnable, delayMs)
        } else {
            mainHandler.postDelayed(runnable, delayMs)
        }
    }

    private fun removeMainHandlerCallback(runnable: Runnable) {
        val override = mainThreadRemoveCallbackOverride
        if (override != null) {
            override.invoke(runnable)
        } else {
            mainHandler.removeCallbacks(runnable)
        }
    }

    private fun clearMainHandlerCallbacks() {
        val override = mainThreadClearOverride
        if (override != null) {
            override.invoke()
        } else {
            mainHandler.removeCallbacksAndMessages(null)
        }
    }

    private fun safeResolve(call: PluginCall, payload: JSObject? = null) {
        if (isDestroyed.get()) return
        try {
            if (payload != null) {
                call.resolve(payload)
            } else {
                call.resolve()
            }
        } catch (_: Exception) {
            // Ignore if bridge is already tearing down.
        }
    }

    private fun safeReject(call: PluginCall, message: String, err: Exception? = null) {
        if (isDestroyed.get()) return
        try {
            if (err != null) {
                call.reject(message, err)
            } else {
                call.reject(message)
            }
        } catch (_: Exception) {
            // Ignore if bridge is already tearing down.
        }
    }

    internal fun submitNetworkTask(
        call: PluginCall? = null,
        rejectedMessage: String = "Plugin is destroyed",
        task: () -> Unit,
    ): Boolean = submitToExecutor(aiExecutor, call, rejectedMessage, task)

    internal fun submitIoTask(
        call: PluginCall? = null,
        rejectedMessage: String = "Plugin is destroyed",
        task: () -> Unit,
    ): Boolean = submitToExecutor(pluginIoExecutor, call, rejectedMessage, task)

    private fun submitToExecutor(
        executor: ExecutorService,
        call: PluginCall?,
        rejectedMessage: String,
        task: () -> Unit,
    ): Boolean {
        if (isDestroyed.get()) {
            if (call != null) {
                try {
                    call.reject(rejectedMessage)
                } catch (_: Exception) {
                    // Ignore if bridge is already torn down.
                }
            }
            return false
        }
        return try {
            executor.execute {
                if (isDestroyed.get()) return@execute
                task()
            }
            true
        } catch (_: RejectedExecutionException) {
            if (call != null) {
                try {
                    call.reject(rejectedMessage)
                } catch (_: Exception) {
                    // Ignore if bridge is already torn down.
                }
            }
            false
        }
    }
    private val oauthLock = Any()
    private var pendingSoundCloudOAuthCall: PluginCall? = null
    private var soundCloudOAuthPhase: SoundCloudOAuthPhase = SoundCloudOAuthPhase.IDLE
    private var soundCloudOAuthSessionToken: Long = 0L
    private var soundCloudOAuthLaunchedAtMs: Long = 0L
    private var oauthResumeCancelRunnable: Runnable? = null

    private val exportLock = Any()
    private var activeExportId: String? = null
    private var activeStagedServer: AndroidStagedExportServer? = null

    internal fun activePendingExportIdsSnapshot(): Set<String> = synchronized(exportLock) {
        activeExportId?.let { setOf(it) } ?: emptySet()
    }

    internal fun tryAcquireExportSlot(exportId: String): Boolean = synchronized(exportLock) {
        if (activeExportId != null) {
            val server = activeStagedServer
            val isStaleClosedUpload = server != null && server.isClosed && !server.isUploadComplete
            if (!isStaleClosedUpload) {
                return false
            }
            activeStagedServer = null
            activeExportId = null
        }
        activeExportId = exportId
        true
    }

    internal fun attachStagedExportServer(
        sessionId: String,
        server: AndroidStagedExportServer,
    ): Boolean = synchronized(exportLock) {
        if (isDestroyed.get() || activeExportId != sessionId) {
            false
        } else {
            activeStagedServer = server
            true
        }
    }

    internal fun handleStagedExportServerClosed(sessionId: String, completed: Boolean) {
        if (!completed) {
            releaseExportSlot(sessionId)
        }
    }

    internal fun resetStagedExportForPageReload() {
        val serverToAbort = synchronized(exportLock) {
            val server = activeStagedServer ?: return@synchronized null
            activeStagedServer = null
            if (activeExportId == server.sessionId) {
                activeExportId = null
            }
            server
        }
        serverToAbort?.abort()
    }

    internal fun releaseExportSlot(exportId: String? = null) {
        val serverToClose = synchronized(exportLock) {
            if (exportId != null && activeExportId != exportId) {
                return
            }
            val server = activeStagedServer
            activeStagedServer = null
            activeExportId = null
            server
        }
        serverToClose?.close()
    }

    internal fun stripPayloadAndBindStagedId(
        callData: JSObject,
        stagedExportId: String,
        safeFileName: String,
        mimeType: String,
    ) {
        callData.remove("data")
        callData.remove("encoding")
        callData.put("stagedExportId", stagedExportId)
        callData.put("fileName", safeFileName)
        callData.put("mimeType", mimeType)
    }

    internal fun submitBackgroundTask(
        onRejected: (() -> Unit)? = null,
        task: () -> Unit,
    ): Boolean {
        if (isDestroyed.get() || pluginIoExecutor.isShutdown) {
            onRejected?.invoke()
            return false
        }
        return try {
            pluginIoExecutor.execute {
                if (isDestroyed.get()) {
                    onRejected?.invoke()
                    return@execute
                }
                task()
            }
            true
        } catch (_: RejectedExecutionException) {
            onRejected?.invoke()
            false
        }
    }

    internal fun submitStagedExportTask(
        onRejected: (() -> Unit)? = null,
        task: () -> Unit,
    ): Boolean {
        if (isDestroyed.get() || stagedExportExecutor.isShutdown) {
            onRejected?.invoke()
            return false
        }
        return try {
            stagedExportExecutor.execute {
                if (isDestroyed.get()) {
                    onRejected?.invoke()
                    return@execute
                }
                task()
            }
            true
        } catch (_: RejectedExecutionException) {
            onRejected?.invoke()
            false
        }
    }

    private data class PendingMediaAction(
        val seq: Long,
        val action: String,
        val positionMs: Long?,
        val mediaId: String?,
        val closeGeneration: Long?,
        val query: String? = null,
        val mediaFocus: String? = null,
        val title: String? = null,
        val artist: String? = null,
        val album: String? = null,
        val repeatMode: String? = null,
        val shuffleMode: String? = null,
    )

    private val mediaBridgeReady = AtomicBoolean(false)
    private val pendingMediaActionLock = Any()
    private var pendingMediaAction: PendingMediaAction? = null

    internal fun isMediaBridgeReady(): Boolean = mediaBridgeReady.get()

    internal fun resetMediaBridgeForPageReload() {
        synchronized(pendingMediaActionLock) {
            mediaBridgeReady.set(false)
        }
        MediaPlaybackService.onFrontendBridgeDetached()
    }

    internal fun handleColdStartMediaResume(
        mediaId: String?,
        query: String? = null,
        mediaFocus: String? = null,
        title: String? = null,
        artist: String? = null,
        album: String? = null,
    ) {
        val resolvedSearch = VoiceSearchQueryResolver.parse(
            rawQuery = query,
            mediaFocus = mediaFocus,
            title = title,
            artist = artist,
            album = album,
        )
        val cleanQuery = resolvedSearch.query.takeIf { it.isNotEmpty() }
        if (cleanQuery != null) {
            dispatchMediaAction(
                action = "playFromSearch",
                positionMs = null,
                mediaId = null,
                query = cleanQuery,
                mediaFocus = resolvedSearch.mediaFocus,
                title = resolvedSearch.title,
                artist = resolvedSearch.artist,
                album = resolvedSearch.album,
            )
            return
        }
        val cleanId = mediaId?.trim()?.takeIf { it.isNotEmpty() }
        val action = if (cleanId != null) "playFromMediaId" else "play"
        dispatchMediaAction(action, positionMs = null, mediaId = cleanId)
    }

    internal fun handleColdStartMediaResume(resume: ParsedIncomingIntent.ColdStartMediaResume) {
        handleColdStartMediaResume(
            mediaId = resume.mediaId,
            query = resume.query,
            mediaFocus = resume.mediaFocus,
            title = resume.title,
            artist = resume.artist,
            album = resume.album,
        )
    }

    override fun load() {
        super.load()
        isDestroyed.set(false)
        mediaBridgeReady.set(false)
        synchronized(pendingMediaActionLock) {
            pendingMediaAction = null
        }
        activeInstance = this
        MediaPlaybackService.resetCloseDismissal()
        MediaPlaybackService.onFrontendBridgeDetached()
        MediaPlaybackService.actionListener = { action, positionMs, mediaId ->
            dispatchMediaAction(action, positionMs, mediaId)
        }
        MediaPlaybackService.searchActionListener = { request ->
            dispatchMediaAction(
                action = "playFromSearch",
                positionMs = null,
                mediaId = null,
                query = request.query,
                mediaFocus = request.mediaFocus,
                title = request.title,
                artist = request.artist,
                album = request.album,
            )
        }
        MediaPlaybackService.modeActionListener = { action, mode ->
            when (action) {
                "setRepeatMode" -> dispatchMediaAction(
                    action = action,
                    positionMs = null,
                    repeatMode = mode,
                )
                "setShuffleMode" -> dispatchMediaAction(
                    action = action,
                    positionMs = null,
                    shuffleMode = mode,
                )
            }
        }
        MediaPlaybackService.audioInterruptionListener = { event ->
            dispatchAudioInterruption(event)
        }
        (activity as? MainActivity)?.consumePendingOAuthCallbackUrl()?.let { pendingUrl ->
            handleIncomingSoundCloudOAuthCallback(pendingUrl)
        }
        (activity as? MainActivity)?.consumePendingVerificationLink()?.let { pending ->
            handleIncomingVerificationLink(pending)
        }
        val cacheDir = runCatching { context.cacheDir }.getOrNull()
        if (cacheDir != null) {
            scheduleExportCacheCleanup(
                cacheDir = cacheDir,
                activePendingExportIds = activePendingExportIdsSnapshot(),
            )
        }
    }

    public override fun handleOnDestroy() {
        isDestroyed.set(true)
        val (serverToAbort, preservedActiveIds) = synchronized(exportLock) {
            val server = activeStagedServer
            activeStagedServer = null
            if (server != null) {
                // Upload was still open before SAF launch: abort its pending file and release slot.
                if (activeExportId == server.sessionId) {
                    activeExportId = null
                }
                server to emptySet<String>()
            } else {
                // Keep any active SAF pending export file on disk in case Activity is recreated.
                val ids = activeExportId?.let { setOf(it) } ?: emptySet()
                null to ids
            }
        }
        serverToAbort?.abort()
        val safeCacheDir = resolveCacheDir()
        if (safeCacheDir != null) {
            scheduleExportCacheCleanup(
                cacheDir = safeCacheDir,
                activePendingExportIds = preservedActiveIds,
            )
        }
        cancelOAuthResumeTimeout()
        clearMainHandlerCallbacks()
        SourceWebViewLoginDialog.dismissForHost(bridge?.activity)
        val destroyedOAuthCall = synchronized(oauthLock) {
            val pending = pendingSoundCloudOAuthCall
            pendingSoundCloudOAuthCall = null
            soundCloudOAuthPhase = SoundCloudOAuthPhase.IDLE
            soundCloudOAuthSessionToken++
            pending
        }
        destroyedOAuthCall?.let {
            try {
                it.reject("OAuth authorization cancelled")
            } catch (_: Exception) {
                // Ignore if bridge is already torn down.
            }
        }
        val isConfigChange = isActivityChangingConfigurations()
        if (activeInstance === this) {
            if (!isConfigChange) {
                val safeContext = try {
                    bridge?.context
                } catch (_: Exception) {
                    null
                }
                MediaPlaybackService.dispatchClear(safeContext)
            }
            activeInstance = null
            MediaPlaybackService.onFrontendBridgeDetached()
            MediaPlaybackService.actionListener = null
            MediaPlaybackService.searchActionListener = null
            MediaPlaybackService.modeActionListener = null
            MediaPlaybackService.audioInterruptionListener = null
        }
        mediaBridgeReady.set(false)
        synchronized(pendingMediaActionLock) {
            pendingMediaAction = null
        }
        FoliaHttpClients.cancelByTag(httpScopeTag)
        aiExecutor.shutdownNow()
        pluginIoExecutor.shutdownNow()
        stagedExportExecutor.shutdownNow()
        super.handleOnDestroy()
    }

    private fun buildMediaActionPayload(
        seq: Long,
        action: String,
        positionMs: Long?,
        closeGen: Long?,
        mediaId: String?,
        query: String? = null,
        mediaFocus: String? = null,
        title: String? = null,
        artist: String? = null,
        album: String? = null,
        repeatMode: String? = null,
        shuffleMode: String? = null,
    ): JSObject = JSObject().apply {
        put("seq", seq)
        put("action", action)
        if (positionMs != null) put("positionMs", positionMs)
        if (closeGen != null) put("closeGeneration", closeGen)
        if (!mediaId.isNullOrBlank()) put("mediaId", mediaId)
        if (!query.isNullOrBlank()) put("query", query)
        if (!mediaFocus.isNullOrBlank()) put("mediaFocus", mediaFocus)
        if (!title.isNullOrBlank()) put("title", title)
        if (!artist.isNullOrBlank()) put("artist", artist)
        if (!album.isNullOrBlank()) put("album", album)
        if (!repeatMode.isNullOrBlank()) put("repeatMode", repeatMode)
        if (!shuffleMode.isNullOrBlank()) put("shuffleMode", shuffleMode)
    }

    internal fun dispatchMediaAction(
        action: String,
        positionMs: Long?,
        mediaId: String? = null,
        query: String? = null,
        mediaFocus: String? = null,
        title: String? = null,
        artist: String? = null,
        album: String? = null,
        repeatMode: String? = null,
        shuffleMode: String? = null,
    ) {
        if (isDestroyed.get()) return
        val normalizedMediaId = mediaId?.trim()?.takeIf { it.isNotEmpty() }
        val normalizedQuery = query?.trim()?.takeIf { it.isNotEmpty() }
        val normalizedFocus = mediaFocus?.trim()?.takeIf { it.isNotEmpty() }
        val normalizedTitle = title?.trim()?.takeIf { it.isNotEmpty() }
        val normalizedArtist = artist?.trim()?.takeIf { it.isNotEmpty() }
        val normalizedAlbum = album?.trim()?.takeIf { it.isNotEmpty() }
        val normalizedRepeatMode = repeatMode?.trim()?.takeIf { it.isNotEmpty() }
        val normalizedShuffleMode = shuffleMode?.trim()?.takeIf { it.isNotEmpty() }
        val seq = nextMediaActionSeq()
        val closeGen = if (action == "close") {
            MediaPlaybackService.currentCloseGeneration().takeIf { it > 0L }
        } else {
            null
        }
        if (!mediaBridgeReady.get()) {
            synchronized(pendingMediaActionLock) {
                if (!mediaBridgeReady.get()) {
                    val incoming = PendingMediaAction(
                        seq = seq,
                        action = action,
                        positionMs = positionMs,
                        mediaId = normalizedMediaId,
                        closeGeneration = closeGen,
                        query = normalizedQuery,
                        mediaFocus = normalizedFocus,
                        title = normalizedTitle,
                        artist = normalizedArtist,
                        album = normalizedAlbum,
                        repeatMode = normalizedRepeatMode,
                        shuffleMode = normalizedShuffleMode,
                    )
                    val existing = pendingMediaAction
                    if (existing == null || !(isGenericPlayAction(incoming) && isSpecificResumeAction(existing))) {
                        pendingMediaAction = incoming
                    }
                    return
                }
            }
        }
        val payload = buildMediaActionPayload(
            seq = seq,
            action = action,
            positionMs = positionMs,
            closeGen = closeGen,
            mediaId = normalizedMediaId,
            query = normalizedQuery,
            mediaFocus = normalizedFocus,
            title = normalizedTitle,
            artist = normalizedArtist,
            album = normalizedAlbum,
            repeatMode = normalizedRepeatMode,
            shuffleMode = normalizedShuffleMode,
        )
        val script = buildMediaActionDispatchScript(
            seq = seq,
            action = action,
            positionMs = positionMs,
            closeGeneration = closeGen,
            mediaId = normalizedMediaId,
            query = normalizedQuery,
            mediaFocus = normalizedFocus,
            title = normalizedTitle,
            artist = normalizedArtist,
            album = normalizedAlbum,
            repeatMode = normalizedRepeatMode,
            shuffleMode = normalizedShuffleMode,
        )
        val deliver = Runnable {
            if (isDestroyed.get()) return@Runnable
            try {
                bridge?.webView?.evaluateJavascript(script, null)
            } catch (_: Exception) {
                // Fall through to Capacitor plugin listener channel.
            }
            try {
                notifyListeners("mediaAction", payload, false)
            } catch (_: Exception) {
                // Ignore if bridge is tearing down.
            }
        }
        if (isOnMainThread()) {
            deliver.run()
        } else {
            postToMainHandler(deliver)
        }
    }

    private fun isGenericPlayAction(action: PendingMediaAction): Boolean =
        action.action == "play" && action.mediaId.isNullOrBlank() && action.query.isNullOrBlank()

    private fun isSpecificResumeAction(action: PendingMediaAction): Boolean =
        (action.action == "playFromSearch" && !action.query.isNullOrBlank()) ||
            (action.action == "playFromMediaId" && !action.mediaId.isNullOrBlank())

    internal fun markMediaBridgeReadyAndConsumePending(
        activityResumeOverride: ParsedIncomingIntent.ColdStartMediaResume? = null,
    ): JSObject? {
        val buffered = synchronized(pendingMediaActionLock) {
            mediaBridgeReady.set(true)
            val current = pendingMediaAction
            pendingMediaAction = null
            current
        }
        MediaPlaybackService.onFrontendBridgeReady()
        val servicePending = MediaPlaybackService.consumePendingResumeCommand()
        val activityResume = activityResumeOverride
            ?: (resolveActivity() as? MainActivity)?.consumePendingColdStartMediaResumeRequest()
        val activityMediaId = activityResume?.mediaId?.trim()?.takeIf { it.isNotEmpty() }

        val serviceAction = servicePending?.let { pending ->
            val resolvedSearch = if (pending.action == "playFromSearch") {
                VoiceSearchQueryResolver.parse(
                    rawQuery = pending.query,
                    mediaFocus = pending.mediaFocus,
                    title = pending.searchTitle,
                    artist = pending.searchArtist,
                    album = pending.searchAlbum,
                )
            } else {
                null
            }
            val resolvedQuery = resolvedSearch?.query?.takeIf { it.isNotEmpty() }
            val resolvedMediaId = pending.mediaId?.trim()?.takeIf { it.isNotEmpty() } ?: activityMediaId
            val resolvedAction = when {
                pending.action == "playFromSearch" && resolvedQuery != null -> "playFromSearch"
                pending.action == "playFromMediaId" || resolvedMediaId != null -> "playFromMediaId"
                else -> pending.action
            }
            PendingMediaAction(
                seq = nextMediaActionSeq(),
                action = resolvedAction,
                positionMs = null,
                mediaId = if (resolvedAction == "playFromSearch") null else resolvedMediaId,
                closeGeneration = null,
                query = if (resolvedAction == "playFromSearch") resolvedQuery else null,
                mediaFocus = if (resolvedAction == "playFromSearch") resolvedSearch?.mediaFocus else null,
                title = if (resolvedAction == "playFromSearch") resolvedSearch?.title else null,
                artist = if (resolvedAction == "playFromSearch") resolvedSearch?.artist else null,
                album = if (resolvedAction == "playFromSearch") resolvedSearch?.album else null,
            )
        }

        val activityAction = activityResume?.let { resume ->
            val resolvedSearch = VoiceSearchQueryResolver.parse(
                rawQuery = resume.query,
                mediaFocus = resume.mediaFocus,
                title = resume.title,
                artist = resume.artist,
                album = resume.album,
            )
            val resolvedQuery = resolvedSearch.query.takeIf { it.isNotEmpty() }
            when {
                resolvedQuery != null -> PendingMediaAction(
                    seq = nextMediaActionSeq(),
                    action = "playFromSearch",
                    positionMs = null,
                    mediaId = null,
                    closeGeneration = null,
                    query = resolvedQuery,
                    mediaFocus = resolvedSearch.mediaFocus,
                    title = resolvedSearch.title,
                    artist = resolvedSearch.artist,
                    album = resolvedSearch.album,
                )
                activityMediaId != null -> PendingMediaAction(
                    seq = nextMediaActionSeq(),
                    action = "playFromMediaId",
                    positionMs = null,
                    mediaId = activityMediaId,
                    closeGeneration = null,
                )
                else -> PendingMediaAction(
                    seq = nextMediaActionSeq(),
                    action = "play",
                    positionMs = null,
                    mediaId = null,
                    closeGeneration = null,
                )
            }
        }

        val resolved = when {
            buffered != null && !isGenericPlayAction(buffered) -> buffered
            buffered != null && serviceAction != null && isSpecificResumeAction(serviceAction) -> serviceAction
            buffered != null && activityAction != null && isSpecificResumeAction(activityAction) -> activityAction
            buffered != null -> buffered
            serviceAction != null && isGenericPlayAction(serviceAction) && activityAction != null && isSpecificResumeAction(activityAction) -> activityAction
            serviceAction != null -> serviceAction
            activityAction != null -> activityAction
            else -> null
        }
        return resolved?.let {
            buildMediaActionPayload(
                seq = it.seq,
                action = it.action,
                positionMs = it.positionMs,
                closeGen = it.closeGeneration,
                mediaId = it.mediaId,
                query = it.query,
                mediaFocus = it.mediaFocus,
                title = it.title,
                artist = it.artist,
                album = it.album,
                repeatMode = it.repeatMode,
                shuffleMode = it.shuffleMode,
            )
        }
    }

    @PluginMethod
    fun notifyMediaBridgeReady(call: PluginCall) {
        val pendingPayload = markMediaBridgeReadyAndConsumePending()
        val result = JSObject().apply {
            if (pendingPayload != null) {
                put("pendingAction", pendingPayload)
            } else {
                put("pendingAction", JSONObject.NULL)
            }
        }
        call.resolve(result)
    }

    fun emitBackgroundState(isBackground: Boolean) {
        if (isDestroyed.get()) return
        val payload = JSObject().apply {
            put("background", isBackground)
        }
        val script = buildBackgroundStateDispatchScript(isBackground)
        val deliver = Runnable {
            if (isDestroyed.get()) return@Runnable
            try {
                bridge?.webView?.evaluateJavascript(script, null)
            } catch (_: Exception) {
                // Fall through to Capacitor plugin listener channel.
            }
            try {
                notifyListeners("appBackgroundChanged", payload, false)
            } catch (_: Exception) {
                // Ignore if bridge is tearing down.
            }
        }
        if (isOnMainThread()) {
            deliver.run()
        } else {
            postToMainHandler(deliver)
        }
    }

    private fun buildAudioInterruptionPayload(event: AudioInterruptionEvent): JSObject = JSObject().apply {
        put("seq", event.seq)
        put("serviceGeneration", event.serviceGeneration)
        put("active", event.active)
        put("phase", event.phase.wireValue)
        put("kind", event.kind.wireValue)
        put("audioMode", event.audioMode)
        put("timestampMs", event.timestampMs)
    }

    internal fun dispatchAudioInterruption(event: AudioInterruptionEvent) {
        if (isDestroyed.get()) return
        val payload = buildAudioInterruptionPayload(event)
        val script = buildAudioInterruptionDispatchScript(event)
        val deliver = Runnable {
            if (isDestroyed.get()) return@Runnable
            try {
                bridge?.webView?.evaluateJavascript(script, null)
            } catch (_: Exception) {
                // Fall through to Capacitor plugin listener channel.
            }
            try {
                notifyListeners("audioInterruption", payload, false)
            } catch (_: Exception) {
                // Ignore if bridge is tearing down.
            }
        }
        if (isOnMainThread()) {
            deliver.run()
        } else {
            postToMainHandler(deliver)
        }
    }

    internal fun buildNetworkStatePayload(snapshot: NetworkSnapshot): JSObject = JSObject().apply {
        put("seq", snapshot.seq)
        put("connected", snapshot.connected)
        put("validated", snapshot.validated)
        put("transport", snapshot.transport.wireValue)
        put("metered", snapshot.metered)
        put("dataSaver", snapshot.dataSaver)
        put("networkHandle", snapshot.networkHandle.toString())
        put("generation", snapshot.generation)
        put("reason", snapshot.reason)
    }

    fun emitNetworkState(snapshot: NetworkSnapshot) {
        if (isDestroyed.get()) return
        val payload = buildNetworkStatePayload(snapshot)
        val script = buildNetworkStateDispatchScript(snapshot)
        val deliver = Runnable {
            if (isDestroyed.get()) return@Runnable
            try {
                bridge?.webView?.evaluateJavascript(script, null)
            } catch (_: Exception) {
                // Fall through to Capacitor plugin listener channel.
            }
            try {
                notifyListeners("networkStateChanged", payload, false)
            } catch (_: Exception) {
                // Ignore if bridge is tearing down.
            }
        }
        if (isOnMainThread()) {
            deliver.run()
        } else {
            postToMainHandler(deliver)
        }
    }

    @PluginMethod
    fun getAudioInterruptionState(call: PluginCall) {
        call.resolve(buildAudioInterruptionPayload(MediaPlaybackService.currentAudioInterruptionEvent()))
    }

    @PluginMethod
    fun getNetworkState(call: PluginCall) {
        val act = resolveActivity() as? MainActivity
        val snapshot = act?.currentNetworkSnapshot ?: NetworkSnapshot()
        call.resolve(buildNetworkStatePayload(snapshot))
    }

    fun emitSafeAreaInsets(state: SystemBarsState) {
        notifyListeners("safeAreaInsetsChanged", buildSystemBarsPayload(state), true)
    }

    internal fun buildSystemThemePayload(snapshot: SystemThemeSnapshot): JSObject = JSObject().apply {
        put("mode", snapshot.mode.wireValue)
        put("systemIsDaylight", snapshot.systemIsDaylight)
        put("effectiveIsDaylight", snapshot.effectiveIsDaylight)
        put("surfaceColorHex", snapshot.surfaceColorHex)
        put("seq", snapshot.seq)
    }

    internal fun emitSystemThemeChanged(snapshot: SystemThemeSnapshot) {
        if (isDestroyed.get()) return
        val payload = buildSystemThemePayload(snapshot)
        val script = SystemThemeStateTracker.buildWebSyncScript(snapshot)
        val deliver = Runnable {
            if (isDestroyed.get()) return@Runnable
            try {
                bridge?.webView?.evaluateJavascript(script, null)
            } catch (_: Exception) {
                // Fall through to Capacitor plugin listener channel.
            }
            try {
                notifyListeners("systemThemeChanged", payload, false)
            } catch (_: Exception) {
                // Ignore if bridge is tearing down.
            }
        }
        if (isOnMainThread()) {
            deliver.run()
        } else {
            postToMainHandler(deliver)
        }
    }

    internal fun buildExternalIntentPayload(intent: ExternalIntentPayload): JSObject = JSObject().apply {
        put("seq", intent.seq)
        put("kind", intent.kind)
        intent.action?.let { put("action", it) }
        intent.text?.let { put("text", it) }
        intent.url?.let { put("url", it) }
        intent.subject?.let { put("subject", it) }
        intent.queryHint?.let { put("queryHint", it) }
        intent.route?.let { put("route", it) }
        intent.query?.let { put("query", it) }
        intent.mediaFocus?.let { put("mediaFocus", it) }
        intent.target?.let { put("target", it) }
        intent.sourceId?.let { put("sourceId", it) }
        intent.trackId?.let { put("trackId", it) }
        intent.audioUri?.let { put("audioUri", it) }
        intent.audioProxyUrl?.let { put("audioProxyUrl", it) }
        intent.mimeType?.let { put("mimeType", it) }
        intent.displayName?.let { put("displayName", it) }
        intent.durationMs?.let { put("durationMs", it) }
        intent.fileSize?.let { put("fileSize", it) }
        intent.title?.let { put("title", it) }
        intent.artist?.let { put("artist", it) }
        intent.album?.let { put("album", it) }
        intent.hasEmbeddedCover?.let { put("hasEmbeddedCover", it) }
        intent.audioItems?.takeIf { it.isNotEmpty() }?.let { items ->
            val arr = JSArray()
            for (item in items) {
                arr.put(
                    JSObject().apply {
                        put("audioUri", item.audioUri)
                        put("audioProxyUrl", item.audioProxyUrl)
                        put("mimeType", item.mimeType)
                        put("displayName", item.displayName)
                        put("durationMs", item.durationMs)
                        put("fileSize", item.fileSize)
                        item.title?.let { put("title", it) }
                        item.artist?.let { put("artist", it) }
                        item.album?.let { put("album", it) }
                        put("hasEmbeddedCover", item.hasEmbeddedCover)
                    },
                )
            }
            put("audioItems", arr)
        }
        intent.skippedCount?.takeIf { it > 0 }?.let { put("skippedCount", it) }
        intent.reason?.let { put("reason", it) }
    }

    internal fun emitExternalIntent(intent: ExternalIntentPayload) {
        if (isDestroyed.get()) return
        val payload = buildExternalIntentPayload(intent)
        val script = IncomingIntentParser.buildWebDispatchScript(intent)
        val deliver = Runnable {
            if (isDestroyed.get()) return@Runnable
            try {
                bridge?.webView?.evaluateJavascript(script, null)
            } catch (_: Exception) {
                // Fall through to Capacitor plugin listener channel.
            }
            try {
                notifyListeners("externalIntent", payload, false)
            } catch (_: Exception) {
                // Ignore if bridge is tearing down.
            }
        }
        if (isOnMainThread()) {
            deliver.run()
        } else {
            postToMainHandler(deliver)
        }
    }

    private fun buildSystemBarsPayload(state: SystemBarsState): JSObject = JSObject().apply {
        put("top", state.top)
        put("right", state.right)
        put("bottom", state.bottom)
        put("left", state.left)
        put("immersive", state.immersive)
        put("statusBarVisible", state.statusBarVisible)
        put("navigationBarVisible", state.navigationBarVisible)
        put("isInMultiWindowMode", state.isInMultiWindowMode)
    }

    @PluginMethod
    fun updateMediaState(call: PluginCall) {
        val title = call.getString("title") ?: "Folia"
        val artist = call.getString("artist") ?: ""
        val album = call.getString("album") ?: ""
        val coverProvided = call.data.has("coverUrl") && !call.data.isNull("coverUrl")
        val coverUrl = if (coverProvided) call.getString("coverUrl") ?: "" else ""
        val isPlaying = call.getBoolean("isPlaying", false) ?: false
        val isBuffering = call.getBoolean("isBuffering", false) ?: false
        val activeMediaStreamCount = (call.getInt("activeMediaStreamCount") ?: 1).coerceAtLeast(0)
        val requiresNetwork = call.getBoolean("requiresNetwork", true) ?: true
        val mediaId = call.getString("mediaId") ?: ""
        val durationMs = (call.getDouble("durationMs") ?: 0.0).toLong().coerceAtLeast(0L)
        val positionMs = (call.getDouble("positionMs") ?: 0.0).toLong().coerceAtLeast(0L)
        val closeAckGeneration = (call.getDouble("closeAckGeneration") ?: 0.0).toLong().coerceAtLeast(0L)
        val rawQueue = call.getArray("queue")
        val queueProvided = rawQueue != null && call.data.has("queue") && !call.data.isNull("queue")
        val queue = parseMediaQueueItems(rawQueue)
        val repeatMode = MediaPlaybackService.mapSessionRepeatModeToLoopMode(
            MediaPlaybackService.mapLoopModeToSessionRepeatMode(call.getString("repeatMode")),
        )
        val shuffleMode = MediaPlaybackService.mapSessionShuffleModeToWire(
            MediaPlaybackService.mapShuffleModeToSessionShuffleMode(call.getString("shuffleMode")),
        )
        updateActiveExternalAudioFromMediaState(mediaId, queue.map { it.mediaId }, queueProvided = queueProvided)

        val snapshot = MediaPlaybackStateSnapshot(
            title = title,
            artist = artist,
            album = album,
            coverUrl = coverUrl,
            isPlaying = isPlaying,
            durationMs = durationMs,
            positionMs = positionMs,
            closeAckGeneration = closeAckGeneration,
            isBuffering = isBuffering,
            requiresNetwork = requiresNetwork,
            mediaId = mediaId,
            queue = queue,
            queueProvided = queueProvided,
            activeMediaStreamCount = activeMediaStreamCount,
            coverProvided = coverProvided,
            repeatMode = repeatMode,
            shuffleMode = shuffleMode,
        )

        val act = resolveActivity()
        if (
            act is MainActivity &&
            (isPlaying || isBuffering) &&
            !MediaPlaybackService.shouldSuppressStateUpdate(
                MediaPlaybackService.dismissedByUser,
                MediaPlaybackService.currentCloseGeneration(),
                snapshot,
            )
        ) {
            act.ensureNotificationPermissionIfNeeded()
        }

        try {
            val dispatcher = mediaStateDispatcherOverride
            if (dispatcher != null) {
                dispatcher.invoke(snapshot)
            } else {
                MediaPlaybackService.dispatchStateUpdate(context, snapshot)
            }
            call.resolve()
        } catch (err: Exception) {
            call.reject("Failed to update media service", err)
        }
    }

    internal fun parseMediaQueueItems(rawQueue: JSArray?): List<RecentPlaybackTrack> {
        if (rawQueue == null || rawQueue.length() == 0) return emptyList()
        val limit = minOf(rawQueue.length(), RecentPlaybackStore.MAX_QUEUE_ITEMS)
        val result = ArrayList<RecentPlaybackTrack>(limit)
        for (i in 0 until limit) {
            val obj = rawQueue.optJSONObject(i) ?: continue
            val itemTitle = obj.optString("title", "").trim()
            if (itemTitle.isEmpty()) continue
            val itemArtist = obj.optString("artist", "").trim()
            val itemAlbum = obj.optString("album", "").trim()
            val itemMediaId = obj.optString("mediaId", "").trim().ifEmpty {
                RecentPlaybackStore.buildFallbackMediaId(itemTitle, itemArtist, itemAlbum)
            }
            val itemCover = obj.optString("coverUrl", "").trim()
            val itemDurationMs = obj.optDouble("durationMs", 0.0)
                .takeIf { it.isFinite() }
                ?.toLong()
                ?.coerceAtLeast(0L)
                ?: 0L
            result.add(
                RecentPlaybackTrack(
                    mediaId = itemMediaId,
                    title = itemTitle,
                    artist = itemArtist,
                    album = itemAlbum,
                    coverUrl = itemCover,
                    durationMs = itemDurationMs,
                    requiresNetwork = obj.optBoolean("requiresNetwork", true),
                ),
            )
        }
        return result
    }

    @PluginMethod
    fun clearMediaState(call: PluginCall) {
        clearActiveExternalAudioIds()
        val clearer = mediaClearDispatcherOverride
        if (clearer != null) {
            clearer.invoke()
        } else {
            MediaPlaybackService.dispatchClear(context)
        }
        call.resolve()
    }

    @PluginMethod
    fun moveTaskToBack(call: PluginCall) {
        val override = moveTaskToBackOverride
        if (override != null) {
            override.invoke()
        } else {
            activity?.runOnUiThread {
                activity?.moveTaskToBack(true)
            }
        }
        call.resolve()
    }

    @PluginMethod
    fun setBackInterceptionEnabled(call: PluginCall) {
        val enabled = call.getBoolean("enabled", false) ?: false
        val override = setBackInterceptionEnabledOverride
        if (override != null) {
            override.invoke(enabled)
        } else {
            (resolveActivity() as? MainActivity)?.setBackInterceptionEnabled(enabled)
        }
        call.resolve()
    }

    @PluginMethod
    fun setGestureExclusionRects(call: PluginCall) {
        val rects = parseCssExclusionRects(call.getArray("rects"))
        val override = setGestureExclusionRectsOverride
        if (override != null) {
            override.invoke(rects)
        } else {
            (resolveActivity() as? MainActivity)?.setGestureExclusionRects(rects)
        }
        call.resolve()
    }

    @PluginMethod
    fun getSafeAreaInsets(call: PluginCall) {
        val act = resolveActivity() as? MainActivity
        val state = systemBarsStateOverride?.invoke() ?: act?.currentSystemBarsState ?: SystemBarsState.DEFAULT
        call.resolve(buildSystemBarsPayload(state))
    }

    @PluginMethod
    fun setImmersiveMode(call: PluginCall) {
        val enabled = when {
            call.data.has("enabled") -> call.getBoolean("enabled", false) ?: false
            call.data.has("immersive") -> call.getBoolean("immersive", false) ?: false
            else -> false
        }
        val override = setImmersiveModeOverride
        if (override != null) {
            override.invoke(enabled) { state ->
                call.resolve(buildSystemBarsPayload(state))
            }
            return
        }
        val act = resolveActivity() as? MainActivity
        if (act == null) {
            call.resolve(buildSystemBarsPayload(SystemBarsState.DEFAULT.copy(immersive = enabled)))
            return
        }
        act.setImmersiveMode(enabled) { state ->
            call.resolve(buildSystemBarsPayload(state))
        }
    }

    @PluginMethod
    fun getImmersiveMode(call: PluginCall) {
        val act = resolveActivity() as? MainActivity
        val state = systemBarsStateOverride?.invoke() ?: act?.currentSystemBarsState ?: SystemBarsState.DEFAULT
        val result = JSObject().apply {
            put("immersive", state.immersive)
            put("statusBarVisible", state.statusBarVisible)
            put("navigationBarVisible", state.navigationBarVisible)
        }
        call.resolve(result)
    }

    @PluginMethod
    fun setKeepScreenOn(call: PluginCall) {
        val enabled = call.getBoolean("enabled", false) ?: false
        val override = keepScreenOnOverride
        if (override != null) {
            override.invoke(enabled)
        } else {
            activity?.runOnUiThread {
                if (enabled) {
                    activity?.window?.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                } else {
                    activity?.window?.clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)
                }
            }
        }
        call.resolve()
    }

    @PluginMethod
    fun setSystemBarAppearance(call: PluginCall) {
        val isLightPage = call.getBoolean("light", false) ?: false
        val hasImmersive = call.data.has("immersive")
        val immersive = if (hasImmersive) (call.getBoolean("immersive", false) ?: false) else null
        val act = resolveActivity()
        val appearanceOverride = setSystemBarAppearanceOverride
        if (appearanceOverride != null) {
            appearanceOverride.invoke(isLightPage)
        } else if (act is MainActivity) {
            act.setSystemBarAppearance(isLightPage)
        } else {
            act?.runOnUiThread {
                val win = act.window ?: return@runOnUiThread
                WindowInsetsControllerCompat(win, win.decorView).apply {
                    isAppearanceLightStatusBars = isLightPage
                    isAppearanceLightNavigationBars = isLightPage
                }
            }
        }
        if (immersive != null) {
            val immersiveOverride = setImmersiveModeOverride
            if (immersiveOverride != null) {
                immersiveOverride.invoke(immersive) { state ->
                    call.resolve(buildSystemBarsPayload(state))
                }
                return
            }
            if (act is MainActivity) {
                act.setImmersiveMode(immersive) { state ->
                    call.resolve(buildSystemBarsPayload(state))
                }
                return
            }
        }
        call.resolve()
    }

    @PluginMethod
    fun getSystemTheme(call: PluginCall) {
        val snapshot = getSystemThemeOverride?.invoke()
            ?: (resolveActivity() as? MainActivity)?.getSystemThemeSnapshot()
            ?: SystemThemeStateTracker.buildSnapshot(
                mode = NativeThemeMode.SYSTEM,
                systemIsDaylight = false,
            )
        call.resolve(buildSystemThemePayload(snapshot))
    }

    @PluginMethod
    fun setNativeTheme(call: PluginCall) {
        val rawMode = call.getString("mode") ?: NativeThemeMode.SYSTEM.wireValue
        val snapshot = setNativeThemeOverride?.invoke(rawMode)
            ?: (resolveActivity() as? MainActivity)?.setNativeThemeMode(rawMode)
            ?: SystemThemeStateTracker.buildSnapshot(
                mode = NativeThemeMode.fromWireValue(rawMode),
                systemIsDaylight = false,
            )
        call.resolve(buildSystemThemePayload(snapshot))
    }

    @PluginMethod
    fun consumePendingExternalIntent(call: PluginCall) {
        val pending = if (consumePendingExternalIntentOverride != null) {
            consumePendingExternalIntentOverride?.invoke()
        } else {
            (resolveActivity() as? MainActivity)?.consumePendingExternalIntent()
        }
        val result = JSObject().apply {
            if (pending != null) {
                put("intent", buildExternalIntentPayload(pending))
            } else {
                put("intent", JSONObject.NULL)
            }
        }
        call.resolve(result)
    }

    @PluginMethod
    fun getAppInfo(call: PluginCall) {
        submitIoTask(call, "Failed to read installed package info") {
            try {
                val pkgName = resolvePackageName()
                val pkgInfo = packageInfoOverride?.invoke(pkgName) ?: run {
                    val pm = resolvePackageManager()
                    if (isAtLeastSdk(Build.VERSION_CODES.TIRAMISU, sdkIntProvider)) {
                        pm.getPackageInfo(pkgName, PackageManager.PackageInfoFlags.of(0))
                    } else {
                        @Suppress("DEPRECATION")
                        pm.getPackageInfo(pkgName, 0)
                    }
                }
                val versionName = pkgInfo.versionName?.trim().orEmpty()
                val versionCode = if (isAtLeastSdk(Build.VERSION_CODES.P, sdkIntProvider)) {
                    pkgInfo.longVersionCode
                } else {
                    @Suppress("DEPRECATION")
                    pkgInfo.versionCode.toLong()
                }
                val result = JSObject().apply {
                    put("versionName", versionName)
                    put("versionCode", versionCode)
                    put("packageName", pkgName)
                }
                safeResolve(call, result)
            } catch (err: Exception) {
                safeReject(call, "Failed to read installed package info", err)
            }
        }
    }

    @PluginMethod
    fun openExternalUrl(call: PluginCall) {
        val rawUrl = call.getString("url")?.trim().orEmpty()
        val parsed = try {
            uriParserOverride?.invoke(rawUrl) ?: Uri.parse(rawUrl)
        } catch (_: Exception) {
            null
        }
        if (parsed == null || parsed.scheme?.lowercase() != "https" || parsed.host.isNullOrBlank()) {
            call.reject("Only valid HTTPS URLs may be opened externally")
            return
        }
        val launchResult = externalUrlLauncherOverride?.invoke(rawUrl) ?: run {
            val launchContext = activity?.takeIf { !it.isFinishing && !it.isDestroyed } ?: context
            CustomTabsLauncher.openUrlDetailed(launchContext, rawUrl)
        }
        val payload = JSObject().apply {
            put("launched", launchResult.launched)
            put("mode", launchResult.mode.wireValue)
            put("browserPackage", launchResult.browserPackage ?: JSObject.NULL)
            put("errorCode", launchResult.errorCode ?: JSObject.NULL)
            put("url", launchResult.url)
        }
        call.resolve(payload)
    }

    private fun buildAiStatusPayload(status: AiCredentialStatus): JSObject = JSObject().apply {
        put("GEMINI_API_KEY", status.geminiConfigured)
        put("OPENAI_API_KEY", status.openaiConfigured)
        put("OPENAI_API_KEY_ENDPOINT", status.openaiEndpoint ?: JSObject.NULL)
    }

    @PluginMethod
    fun getAiCredentialStatus(call: PluginCall) {
        submitIoTask(call, "Failed to read Android AI credential status") {
            try {
                safeResolve(call, buildAiStatusPayload(resolveAiSecretStore().getStatus()))
            } catch (err: Exception) {
                safeReject(call, "Failed to read Android AI credential status", err)
            }
        }
    }

    @PluginMethod
    fun saveAiApiKey(call: PluginCall) {
        val keyName = call.getString("keyName")?.trim().orEmpty()
        val apiKey = call.getString("apiKey") ?: ""
        val endpointUrl = call.getString("endpointUrl")
        if (!AndroidKeystoreSecretStore.isValidKeyName(keyName)) {
            call.reject("Unsupported AI key name")
            return
        }
        submitIoTask(call, "Failed to encrypt and save AI API key") {
            try {
                val status = resolveAiSecretStore().saveApiKey(keyName, apiKey, endpointUrl)
                safeResolve(call, buildAiStatusPayload(status))
            } catch (err: Exception) {
                safeReject(call, "Failed to encrypt and save AI API key", err)
            }
        }
    }

    @PluginMethod
    fun clearAiApiKey(call: PluginCall) {
        val keyName = call.getString("keyName")?.trim().orEmpty()
        if (!AndroidKeystoreSecretStore.isValidKeyName(keyName)) {
            call.reject("Unsupported AI key name")
            return
        }
        submitIoTask(call, "Failed to clear AI API key") {
            try {
                val status = resolveAiSecretStore().clearApiKey(keyName)
                safeResolve(call, buildAiStatusPayload(status))
            } catch (err: Exception) {
                safeReject(call, "Failed to clear AI API key", err)
            }
        }
    }

    @PluginMethod
    fun aiHttpRequest(call: PluginCall) {
        val method = call.getString("method") ?: "POST"
        val url = call.getString("url")?.trim().orEmpty()
        val body = call.getString("body")
        val authSlot = call.getString("authSlot")?.trim().orEmpty()
        val authScheme = call.getString("authScheme")?.trim().orEmpty()
        val endpointUrl = call.getString("endpointUrl")
        val draftApiKey = call.getString("draftApiKey")
        val timeoutMs = (call.getInt("timeoutMs") ?: 60_000).toLong()

        val headers = LinkedHashMap<String, String>()
        val rawHeaders = call.getObject("headers")
        if (rawHeaders != null) {
            val keys = rawHeaders.keys()
            while (keys.hasNext()) {
                val key = keys.next()
                val value = rawHeaders.optString(key, "")
                if (value.isNotEmpty()) {
                    headers[key] = value
                }
            }
        }

        val request = AiProxyRequest(
            method = method,
            url = url,
            headers = headers,
            body = body,
            authSlot = authSlot,
            authScheme = authScheme,
            endpointUrl = endpointUrl,
            draftApiKey = draftApiKey,
            timeoutMs = timeoutMs,
        )

        submitNetworkTask(call, "AI request cancelled") {
            val res = resolveAiHttpProxy().execute(request)
            if (isDestroyed.get() || res.errorCode == "cancelled") {
                return@submitNetworkTask
            }
            val payload = JSObject().apply {
                put("ok", res.ok)
                put("status", res.status)
                put("statusText", res.statusText)
                put("bodyText", res.bodyText)
                put("durationMs", res.durationMs)
                if (res.errorCode != null) put("errorCode", res.errorCode)
                if (res.errorMessage != null) put("errorMessage", res.errorMessage)
            }
            safeResolve(call, payload)
        }
    }

    internal fun buildSystemHealthPayload(snapshot: AndroidSystemHealthSnapshot): JSObject = JSObject().apply {
        put("sdkInt", snapshot.sdkInt)
        put("ignoringBatteryOptimizations", snapshot.ignoringBatteryOptimizations)
        put("powerSaveMode", snapshot.powerSaveMode)
        put("backgroundRestricted", snapshot.backgroundRestricted)
        put("notificationsEnabled", snapshot.notificationsEnabled)
        put("notificationPermissionGranted", snapshot.notificationPermissionGranted)
        put("mediaChannelMuted", snapshot.mediaChannelMuted)
        put("mediaChannelId", snapshot.mediaChannelId)
        put("notificationsUsable", snapshot.notificationsUsable)
        put("hasBatteryRestriction", snapshot.hasBatteryRestriction)
    }

    @PluginMethod
    fun getSystemHealthStatus(call: PluginCall) {
        try {
            val snapshot = systemHealthStatusOverride?.invoke()
                ?: AndroidSystemHealthEvaluator.forContext(context, sdkIntProvider).evaluate(resolvePackageName())
            call.resolve(buildSystemHealthPayload(snapshot))
        } catch (err: Exception) {
            call.reject("Failed to query Android system health status", err)
        }
    }

    @PluginMethod
    fun openAppSettings(call: PluginCall) {
        val target = call.getString("target")?.trim()?.lowercase() ?: "app"
        val pkgName = resolvePackageName()
        val intent = when (target) {
            "notification_channel" -> if (isAtLeastSdk(Build.VERSION_CODES.O, sdkIntProvider)) {
                settingsIntentFactory(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS).apply {
                    putExtra(Settings.EXTRA_APP_PACKAGE, pkgName)
                    putExtra(Settings.EXTRA_CHANNEL_ID, MediaPlaybackService.CHANNEL_ID)
                }
            } else {
                settingsIntentFactory(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                    data = Uri.fromParts("package", pkgName, null)
                }
            }
            "notifications" -> if (isAtLeastSdk(Build.VERSION_CODES.O, sdkIntProvider)) {
                settingsIntentFactory(Settings.ACTION_APP_NOTIFICATION_SETTINGS).apply {
                    putExtra(Settings.EXTRA_APP_PACKAGE, pkgName)
                }
            } else {
                settingsIntentFactory(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                    data = Uri.fromParts("package", pkgName, null)
                }
            }
            "battery" -> settingsIntentFactory(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)
            else -> settingsIntentFactory(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                data = Uri.fromParts("package", pkgName, null)
            }
        }.apply {
            addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        try {
            launchActivity(intent)
            call.resolve()
        } catch (_: Exception) {
            // For notification_channel on API 26+, degrade to app notification settings first before app details.
            if (target == "notification_channel" && isAtLeastSdk(Build.VERSION_CODES.O, sdkIntProvider)) {
                try {
                    val appNotificationFallback = settingsIntentFactory(Settings.ACTION_APP_NOTIFICATION_SETTINGS).apply {
                        putExtra(Settings.EXTRA_APP_PACKAGE, pkgName)
                        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    }
                    launchActivity(appNotificationFallback)
                    call.resolve()
                    return
                } catch (_: Exception) {
                    // Continue to general app details fallback below.
                }
            }
            // Fallback to general app details if a vendor ROM removes battery or notification settings screens.
            try {
                val fallback = settingsIntentFactory(Settings.ACTION_APPLICATION_DETAILS_SETTINGS).apply {
                    data = Uri.fromParts("package", pkgName, null)
                    addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                launchActivity(fallback)
                call.resolve()
            } catch (err: Exception) {
                call.reject("Failed to open Android system settings", err)
            }
        }
    }

    @PluginMethod
    fun shareText(call: PluginCall) {
        val text = call.getString("text")?.trim().orEmpty()
        val title = call.getString("title")?.trim().orEmpty()
        if (text.isEmpty()) {
            call.reject("Nothing to share")
            return
        }
        try {
            val sendIntent = Intent(Intent.ACTION_SEND).apply {
                type = "text/plain"
                putExtra(Intent.EXTRA_TEXT, text)
                if (title.isNotEmpty()) putExtra(Intent.EXTRA_SUBJECT, title)
            }
            val chooser = (Intent.createChooser(sendIntent, title.ifEmpty { "Folia" }) ?: sendIntent).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            launchActivity(chooser)
            call.resolve()
        } catch (err: Exception) {
            call.reject("Failed to launch Android share sheet", err)
        }
    }

    private fun runOnMainThread(block: () -> Unit) {
        if (isDestroyed.get()) return
        val guarded = Runnable {
            if (isDestroyed.get()) return@Runnable
            block()
        }
        if (isOnMainThread()) {
            guarded.run()
        } else {
            postToMainHandler(guarded)
        }
    }

    @PluginMethod
    fun readClipboardText(call: PluginCall) {
        runOnMainThread {
            try {
                val override = clipboardReadOverride
                val extracted = if (override != null) {
                    override.invoke()
                } else {
                    val clipboard = context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
                    if (clipboard == null || !clipboard.hasPrimaryClip()) {
                        ""
                    } else {
                        val clip = clipboard.primaryClip
                        if (clip == null || clip.itemCount <= 0) {
                            ""
                        } else {
                            val item = clip.getItemAt(0)
                            try {
                                item?.coerceToText(context)?.toString() ?: ""
                            } catch (_: Exception) {
                                item?.text?.toString() ?: ""
                            }
                        }
                    }
                }
                call.resolve(JSObject().apply {
                    put("text", extracted)
                })
            } catch (err: Exception) {
                call.reject("Failed to read Android clipboard", err)
            }
        }
    }

    @PluginMethod
    fun writeClipboardText(call: PluginCall) {
        val text = call.getString("text") ?: ""
        val label = call.getString("label")?.trim().takeUnless { it.isNullOrEmpty() } ?: "Folia"
        val sensitive = call.getBoolean("sensitive", false) ?: false
        runOnMainThread {
            try {
                val override = clipboardWriteOverride
                if (override != null) {
                    override.invoke(label, text, sensitive)
                    call.resolve()
                    return@runOnMainThread
                }
                val customSetter = clipboardPrimaryClipSetter
                val clipboard = if (customSetter == null) {
                    context.getSystemService(Context.CLIPBOARD_SERVICE) as? ClipboardManager
                } else {
                    null
                }
                if (customSetter == null && clipboard == null) {
                    call.reject("Android ClipboardManager is unavailable")
                    return@runOnMainThread
                }
                val clip = clipDataFactory(label, text)
                if (sensitive && isAtLeastSdk(Build.VERSION_CODES.TIRAMISU, sdkIntProvider)) {
                    clip.description.extras = sensitiveBundleFactory().apply {
                        putBoolean(ClipDescription.EXTRA_IS_SENSITIVE, true)
                    }
                }
                if (customSetter != null) {
                    customSetter(clip)
                } else {
                    clipboard!!.setPrimaryClip(clip)
                }
                call.resolve()
            } catch (err: Exception) {
                call.reject("Failed to write Android clipboard", err)
            }
        }
    }

    @PluginMethod
    fun beginStagedExport(call: PluginCall) {
        val expectedBytes = call.data.optLong("expectedBytes", -1L)
        if (expectedBytes > AndroidFileExportHelper.MAX_EXPORT_PAYLOAD_BYTES) {
            call.resolve(
                buildExportFailurePayload(
                    "payload-too-large",
                    "Export file exceeds the ${AndroidFileExportHelper.MAX_EXPORT_PAYLOAD_BYTES / (1024 * 1024)} MiB Android limit",
                ),
            )
            return
        }

        val sessionId = AndroidFileExportHelper.generateExportId(16)
        if (!tryAcquireExportSlot(sessionId)) {
            call.resolve(
                buildExportFailurePayload(
                    "export-in-progress",
                    "Another file export is already in progress",
                ),
            )
            return
        }

        val cacheDir = resolveCacheDir()
        if (cacheDir == null) {
            releaseExportSlot(sessionId)
            call.resolve(buildExportFailurePayload("write-failed", "Android cache directory is unavailable"))
            return
        }

        submitBackgroundTask(
            onRejected = {
                AndroidFileExportHelper.deletePendingExportFile(cacheDir, sessionId)
                releaseExportSlot(sessionId)
                call.resolve(buildExportFailurePayload("write-failed", "Android export executor is unavailable"))
            },
        ) {
            var server: AndroidStagedExportServer? = null
            try {
                AndroidFileExportHelper.cleanupStaleExportFiles(
                    cacheDir = cacheDir,
                    activePendingExportIds = activePendingExportIdsSnapshot(),
                )
                val created = AndroidStagedExportServer(
                    cacheDir = cacheDir,
                    sessionId = sessionId,
                    onSessionClosed = { closedSessionId, completed ->
                        handleStagedExportServerClosed(closedSessionId, completed)
                    },
                )
                server = created
                val registered = attachStagedExportServer(sessionId, created)
                if (!registered) {
                    created.abort()
                    releaseExportSlot(sessionId)
                    call.resolve(buildExportFailurePayload("write-failed", "Export session was cancelled before start"))
                    return@submitBackgroundTask
                }

                val started = submitStagedExportTask(
                    onRejected = {
                        created.abort()
                        releaseExportSlot(sessionId)
                        safeResolve(call, buildExportFailurePayload("write-failed", "Android export executor is unavailable"))
                    },
                ) {
                    created.start { runnable -> runnable.run() }
                }
                if (!started) {
                    return@submitBackgroundTask
                }

                call.resolve(JSObject().apply {
                    put("status", "ready")
                    put("sessionId", created.sessionId)
                    put("uploadUrl", created.uploadUrl)
                    put("token", created.token)
                    put("maxBytes", created.maxBytes)
                })
            } catch (err: Exception) {
                server?.abort()
                AndroidFileExportHelper.deletePendingExportFile(cacheDir, sessionId)
                releaseExportSlot(sessionId)
                call.resolve(buildExportFailurePayload("write-failed", err.message ?: "Failed to initialize staged export"))
            }
        }
    }

    @PluginMethod
    fun commitStagedExport(call: PluginCall) {
        val sessionId = call.getString("sessionId")?.trim().orEmpty()
        val safeFileName = AndroidFileExportHelper.sanitizeExportFileName(call.getString("fileName"))
        val mimeType = AndroidFileExportHelper.normalizeMimeType(call.getString("mimeType"))

        if (!AndroidFileExportHelper.isValidExportId(sessionId)) {
            call.resolve(buildExportFailurePayload("missing-payload", "Invalid staged export session"))
            return
        }

        val serverToClose = synchronized(exportLock) {
            if (activeExportId != sessionId) {
                null
            } else {
                val server = activeStagedServer
                activeStagedServer = null
                server
            }
        }
        serverToClose?.close()

        val cacheDir = resolveCacheDir()
        if (cacheDir == null) {
            releaseExportSlot(sessionId)
            call.resolve(buildExportFailurePayload("write-failed", "Android cache directory is unavailable"))
            return
        }

        val pendingFile = AndroidFileExportHelper.pendingExportFile(cacheDir, sessionId)
        if (!pendingFile.isFile) {
            AndroidFileExportHelper.deletePendingExportFile(cacheDir, sessionId)
            releaseExportSlot(sessionId)
            call.resolve(buildExportFailurePayload("missing-payload", "Staged export payload is missing"))
            return
        }

        stripPayloadAndBindStagedId(call.data, sessionId, safeFileName, mimeType)
        launchSafOrShareFallback(call, sessionId, safeFileName, mimeType)
    }

    @PluginMethod
    fun abortStagedExport(call: PluginCall) {
        val sessionId = call.getString("sessionId")?.trim().orEmpty()
        val serverToAbort = synchronized(exportLock) {
            val server = activeStagedServer
            if (server != null && (sessionId.isEmpty() || server.sessionId == sessionId)) {
                activeStagedServer = null
                if (activeExportId == server.sessionId) {
                    activeExportId = null
                }
                server
            } else {
                if (sessionId.isNotEmpty() && activeExportId == sessionId) {
                    activeExportId = null
                }
                null
            }
        }
        serverToAbort?.abort()
        val cacheDir = resolveCacheDir()
        if (AndroidFileExportHelper.isValidExportId(sessionId)) {
            AndroidFileExportHelper.deletePendingExportFile(cacheDir, sessionId)
        }
        call.resolve(JSObject().apply {
            put("aborted", true)
        })
    }

    @PluginMethod
    fun exportFile(call: PluginCall) {
        val safeFileName = AndroidFileExportHelper.sanitizeExportFileName(call.getString("fileName"))
        val mimeType = AndroidFileExportHelper.normalizeMimeType(call.getString("mimeType"))
        val encoding = call.getString("encoding")?.trim()?.lowercase() ?: "utf8"
        val data = call.getString("data")

        if (data == null) {
            call.resolve(buildExportFailurePayload("missing-payload", "Export payload is missing"))
            return
        }
        if (encoding != "utf8" && encoding != "base64") {
            call.resolve(buildExportFailurePayload("invalid-encoding", "Unsupported export encoding: $encoding"))
            return
        }
        if (encoding == "base64") {
            val estimated = AndroidFileExportHelper.estimateDecodedByteLength(data, encoding)
            if (estimated > AndroidFileExportHelper.MAX_EXPORT_PAYLOAD_BYTES) {
                call.resolve(
                    buildExportFailurePayload(
                        "payload-too-large",
                        "Export file exceeds the ${AndroidFileExportHelper.MAX_EXPORT_PAYLOAD_BYTES / (1024 * 1024)} MiB Android limit",
                    ),
                )
                return
            }
        } else if (data.length.toLong() > AndroidFileExportHelper.MAX_EXPORT_PAYLOAD_BYTES) {
            call.resolve(
                buildExportFailurePayload(
                    "payload-too-large",
                    "Export file exceeds the ${AndroidFileExportHelper.MAX_EXPORT_PAYLOAD_BYTES / (1024 * 1024)} MiB Android limit",
                ),
            )
            return
        }

        val exportId = AndroidFileExportHelper.generateExportId(16)
        if (!tryAcquireExportSlot(exportId)) {
            call.resolve(
                buildExportFailurePayload(
                    "export-in-progress",
                    "Another file export is already in progress",
                ),
            )
            return
        }

        val cacheDir = resolveCacheDir()
        if (cacheDir == null) {
            releaseExportSlot(exportId)
            call.resolve(buildExportFailurePayload("write-failed", "Android cache directory is unavailable"))
            return
        }

        submitBackgroundTask(
            onRejected = {
                AndroidFileExportHelper.deletePendingExportFile(cacheDir, exportId)
                releaseExportSlot(exportId)
                call.resolve(buildExportFailurePayload("write-failed", "Android export executor is unavailable"))
            },
        ) {
            try {
                AndroidFileExportHelper.cleanupStaleExportFiles(
                    cacheDir = cacheDir,
                    activePendingExportIds = activePendingExportIdsSnapshot(),
                )
                AndroidFileExportHelper.stagePendingExportPayload(cacheDir, exportId, data, encoding)
                stripPayloadAndBindStagedId(call.data, exportId, safeFileName, mimeType)
                launchSafOrShareFallback(call, exportId, safeFileName, mimeType)
            } catch (err: AndroidFileExportHelper.PayloadTooLargeException) {
                AndroidFileExportHelper.deletePendingExportFile(cacheDir, exportId)
                releaseExportSlot(exportId)
                call.resolve(buildExportFailurePayload("payload-too-large", err.message ?: "Export payload too large"))
            } catch (err: IllegalArgumentException) {
                AndroidFileExportHelper.deletePendingExportFile(cacheDir, exportId)
                releaseExportSlot(exportId)
                call.resolve(buildExportFailurePayload("invalid-payload", err.message ?: "Invalid export payload"))
            } catch (err: Exception) {
                AndroidFileExportHelper.deletePendingExportFile(cacheDir, exportId)
                releaseExportSlot(exportId)
                call.resolve(buildExportFailurePayload("write-failed", err.message ?: "Failed to stage exported file"))
            }
        }
    }

    private fun launchSafOrShareFallback(
        call: PluginCall,
        exportId: String,
        safeFileName: String,
        mimeType: String,
    ) {
        val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = mimeType
            putExtra(Intent.EXTRA_TITLE, safeFileName)
        }
        runOnMainThread {
            if (isDestroyed.get()) {
                AndroidFileExportHelper.deletePendingExportFile(resolveCacheDir(), exportId)
                releaseExportSlot(exportId)
                call.resolve(buildExportFailurePayload("picker-failed", "Plugin destroyed before opening save picker"))
                return@runOnMainThread
            }
            try {
                launchActivityForResult(call, intent, "handleExportFileResult")
            } catch (_: ActivityNotFoundException) {
                shareStagedExportFile(call, exportId, safeFileName, mimeType)
            } catch (err: Exception) {
                AndroidFileExportHelper.deletePendingExportFile(resolveCacheDir(), exportId)
                releaseExportSlot(exportId)
                call.resolve(buildExportFailurePayload("picker-failed", err.message ?: "Failed to open Android save picker"))
            }
        }
    }

    @ActivityCallback
    private fun handleExportFileResult(call: PluginCall?, result: ActivityResult) {
        if (call == null) return
        val stagedExportId = call.getString("stagedExportId")
        val cacheDir = runCatching { context.cacheDir }.getOrNull()
        val targetUri = result.data?.data
        if (result.resultCode != Activity.RESULT_OK || targetUri == null) {
            AndroidFileExportHelper.deletePendingExportFile(cacheDir, stagedExportId)
            releaseExportSlot(stagedExportId)
            call.resolve(JSObject().apply {
                put("status", "cancelled")
            })
            return
        }

        if (cacheDir == null || !AndroidFileExportHelper.isValidExportId(stagedExportId)) {
            AndroidFileExportHelper.deletePendingExportFile(cacheDir, stagedExportId)
            releaseExportSlot(stagedExportId)
            call.resolve(buildExportFailurePayload("missing-payload", "Export payload is missing"))
            return
        }

        val exportId = stagedExportId!!
        submitBackgroundTask(
            onRejected = {
                AndroidFileExportHelper.deletePendingExportFile(cacheDir, exportId)
                releaseExportSlot(exportId)
                call.resolve(buildExportFailurePayload("write-failed", "Android export executor is unavailable"))
            },
        ) {
            try {
                val pendingFile = AndroidFileExportHelper.pendingExportFile(cacheDir, exportId)
                if (!pendingFile.isFile) {
                    call.resolve(buildExportFailurePayload("missing-payload", "Staged export payload is missing"))
                    return@submitBackgroundTask
                }
                val outputStream = try {
                    context.contentResolver.openOutputStream(targetUri, "wt")
                } catch (_: Exception) {
                    null
                } ?: context.contentResolver.openOutputStream(targetUri)
                if (outputStream == null) {
                    safeResolve(call, buildExportFailurePayload("open-stream-failed", "Could not open destination file for writing"))
                    return@submitBackgroundTask
                }
                val bytesWritten = outputStream.use { out ->
                    AndroidFileExportHelper.copyFileToStream(pendingFile, out)
                }
                safeResolve(call, JSObject().apply {
                    put("status", "saved")
                    put("uri", targetUri.toString())
                    put("bytesWritten", bytesWritten)
                })
            } catch (err: AndroidFileExportHelper.PayloadTooLargeException) {
                safeResolve(call, buildExportFailurePayload("payload-too-large", err.message ?: "Export payload too large"))
            } catch (err: IllegalArgumentException) {
                safeResolve(call, buildExportFailurePayload("invalid-payload", err.message ?: "Invalid export payload"))
            } catch (err: Exception) {
                safeResolve(call, buildExportFailurePayload("write-failed", err.message ?: "Failed to write exported file"))
            } finally {
                AndroidFileExportHelper.deletePendingExportFile(cacheDir, exportId)
                releaseExportSlot(exportId)
            }
        }
    }

    private fun shareStagedExportFile(
        call: PluginCall,
        exportId: String,
        fileName: String,
        mimeType: String,
    ) {
        val cacheDir = runCatching { context.cacheDir }.getOrNull()
        if (cacheDir == null) {
            releaseExportSlot(exportId)
            call.resolve(buildExportFailurePayload("write-failed", "Android cache directory is unavailable"))
            return
        }

        submitBackgroundTask(
            onRejected = {
                AndroidFileExportHelper.deletePendingExportFile(cacheDir, exportId)
                releaseExportSlot(exportId)
                call.resolve(buildExportFailurePayload("write-failed", "Android export executor is unavailable"))
            },
        ) {
            try {
                val pendingFile = AndroidFileExportHelper.pendingExportFile(cacheDir, exportId)
                val staged = AndroidFileExportHelper.movePendingToShareExportFile(
                    cacheDir = cacheDir,
                    pendingFile = pendingFile,
                    fileName = fileName,
                    exportId = exportId,
                )
                val bytesWritten = staged.length()
                val contentUri = FileProvider.getUriForFile(
                    context,
                    "${context.packageName}.fileprovider",
                    staged,
                )
                runOnMainThread {
                    try {
                        val hostActivity = activity
                        val launchActivity = hostActivity?.takeIf { !it.isFinishing && !it.isDestroyed }
                        val spec = resolveShareExportLaunchSpec(
                            fileName = fileName,
                            mimeType = mimeType,
                            contentUriString = contentUri.toString(),
                            hasActivity = hostActivity != null,
                            activityIsFinishing = hostActivity?.isFinishing ?: false,
                            activityIsDestroyed = hostActivity?.isDestroyed ?: false,
                        )
                        val chooser = buildShareExportChooserIntent(contentUri, spec)
                        val launchContext: Context = if (spec.useHostActivityContext && launchActivity != null) {
                            launchActivity
                        } else {
                            context
                        }
                        launchContext.startActivity(chooser)
                        safeResolve(call, JSObject().apply {
                            put("status", "saved")
                            put("uri", contentUri.toString())
                            put("bytesWritten", bytesWritten)
                        })
                    } catch (err: Exception) {
                        safeResolve(call, buildExportFailurePayload("share-failed", err.message ?: "Failed to share exported file"))
                    } finally {
                        releaseExportSlot(exportId)
                    }
                }
            } catch (err: AndroidFileExportHelper.PayloadTooLargeException) {
                AndroidFileExportHelper.deletePendingExportFile(cacheDir, exportId)
                releaseExportSlot(exportId)
                safeResolve(call, buildExportFailurePayload("payload-too-large", err.message ?: "Export payload too large"))
            } catch (err: Exception) {
                AndroidFileExportHelper.deletePendingExportFile(cacheDir, exportId)
                releaseExportSlot(exportId)
                safeResolve(call, buildExportFailurePayload("write-failed", err.message ?: "Failed to stage exported file"))
            }
        }
    }

    private fun buildExportFailurePayload(reason: String, message: String): JSObject = JSObject().apply {
        put("status", "failed")
        put("reason", reason)
        put("message", message)
    }

    private fun directorySizeBytes(dir: File?): Long {
        if (dir == null || !dir.exists()) return 0L
        var total = 0L
        val stack = ArrayDeque<File>()
        stack.add(dir)
        while (stack.isNotEmpty()) {
            val current = stack.removeLast()
            val children = current.listFiles() ?: continue
            for (child in children) {
                if (child.isDirectory) {
                    stack.add(child)
                } else {
                    total += child.length()
                }
            }
        }
        return total
    }

    private fun buildStorageInfoPayload(): JSObject = JSObject().apply {
        val cacheDir = resolveCacheDir()
        val filesDir = resolveFilesDir()
        put("cacheBytes", directorySizeBytes(cacheDir))
        put("filesBytes", directorySizeBytes(filesDir))
        put("cachePath", cacheDir?.absolutePath ?: "")
        put("filesPath", filesDir?.absolutePath ?: "")
    }

    @PluginMethod
    fun getStorageInfo(call: PluginCall) {
        submitBackgroundTask(
            onRejected = { call.reject("Plugin destroyed before inspecting Android storage") },
        ) {
            try {
                safeResolve(call, buildStorageInfoPayload())
            } catch (err: Exception) {
                safeReject(call, "Failed to inspect Android storage", err)
            }
        }
    }

    @PluginMethod
    fun clearNativeCache(call: PluginCall) {
        submitBackgroundTask(
            onRejected = { call.reject("Plugin destroyed before clearing Android cache") },
        ) {
            try {
                val evictOverride = evictCoverCacheOverride
                if (evictOverride != null) {
                    evictOverride.invoke()
                } else {
                    FoliaHttpClients.evictCoverCache(context)
                }
                val act = bridge?.activity
                if (act != null && !act.isFinishing && !act.isDestroyed && bridge?.webView != null) {
                    val latch = CountDownLatch(1)
                    act.runOnUiThread {
                        try {
                            bridge?.webView?.clearCache(true)
                        } catch (_: Exception) {
                            // Best-effort WebView disk and memory cache clear.
                        } finally {
                            latch.countDown()
                        }
                    }
                    try {
                        latch.await(1_500L, TimeUnit.MILLISECONDS)
                    } catch (_: InterruptedException) {
                        Thread.currentThread().interrupt()
                    }
                }
                clearAppOwnedCacheDirectory(
                    cacheDir = resolveCacheDir(),
                    activePendingExportIds = activePendingExportIdsSnapshot(),
                    activeExternalAudioIds = activeExternalAudioIdsSnapshot(),
                )
                safeResolve(call, buildStorageInfoPayload())
            } catch (err: Exception) {
                safeReject(call, "Failed to clear Android cache directory", err)
            }
        }
    }

    /**
     * Trims WebView's in-memory Blink/Skia resource cache (includeDiskFiles = false) and notifies
     * registered ComponentCallbacks2 listeners (including Chromium WebView's MemoryPressureListener)
     * with TRIM_MEMORY_MODERATE (< TRIM_MEMORY_COMPLETE) so Chromium purges unreferenced idle GPU
     * tile pools and decoded bitmaps within ~1-2s after closing a wall instead of waiting ~10-12s
     * for idle eviction, while keeping the HTTP disk cache and active audio/UI intact.
     */
    @PluginMethod
    fun trimWebViewMemory(call: PluginCall) {
        submitBackgroundTask {
            FoliaHttpClients.evictIdleConnections()
        }
        val trimOverride = webViewMemoryTrimOverride
        if (trimOverride != null) {
            trimOverride.invoke()
        } else {
            activity?.runOnUiThread {
                try {
                    bridge?.webView?.clearCache(false)
                } catch (_: Exception) {
                    // Best-effort RAM cache trim.
                }
                try {
                    activity?.application?.onTrimMemory(ComponentCallbacks2.TRIM_MEMORY_MODERATE)
                } catch (_: Exception) {
                    // Best-effort moderate memory-pressure signal for WebView GPU tile eviction.
                }
            }
        }
        call.resolve()
    }

    private fun buildSourceAuthStatusPayload(status: SourceCredentialStatus): JSObject = JSObject().apply {
        put("sourceId", status.sourceId)
        put("hasCookie", status.hasCookie)
        if (status.updatedAt != null) {
            put("updatedAt", status.updatedAt)
        } else {
            put("updatedAt", JSObject.NULL)
        }
    }

    @PluginMethod
    fun sourceHttpRequest(call: PluginCall) {
        val sourceId = call.getString("sourceId")?.trim().orEmpty()
        val method = call.getString("method") ?: "GET"
        val url = call.getString("url")?.trim().orEmpty()
        val body = call.getString("body")
        val includeAuth = call.getBoolean("includeAuth", true) ?: true
        val timeoutMs = (call.getInt("timeoutMs") ?: 30_000).toLong()

        val headers = LinkedHashMap<String, String>()
        val rawHeaders = call.getObject("headers")
        if (rawHeaders != null) {
            val keys = rawHeaders.keys()
            while (keys.hasNext()) {
                val key = keys.next()
                val value = rawHeaders.optString(key, "")
                if (value.isNotEmpty()) {
                    headers[key] = value
                }
            }
        }

        val request = SourceProxyRequest(
            sourceId = sourceId,
            method = method,
            url = url,
            headers = headers,
            body = body,
            includeAuth = includeAuth,
            timeoutMs = timeoutMs,
        )

        submitNetworkTask(call, "Source request cancelled") {
            val res = resolveSourceHttpProxy().execute(request)
            if (isDestroyed.get() || res.errorCode == "cancelled") {
                return@submitNetworkTask
            }
            val payload = JSObject().apply {
                put("ok", res.ok)
                put("status", res.status)
                put("statusText", res.statusText)
                put("bodyText", res.bodyText)
                put("contentType", res.contentType)
                put("finalUrl", res.finalUrl)
                put("durationMs", res.durationMs)
                if (res.errorCode != null) put("errorCode", res.errorCode)
                if (res.errorMessage != null) put("errorMessage", res.errorMessage)
            }
            safeResolve(call, payload)
        }
    }

    @PluginMethod
    fun getSourceAuthStatus(call: PluginCall) {
        val sourceId = call.getString("sourceId")?.trim().orEmpty()
        if (!AndroidSourceSecretStore.isValidSourceId(sourceId)) {
            call.reject("Unsupported source id")
            return
        }
        submitIoTask(call, "Failed to read source auth status") {
            try {
                safeResolve(call, buildSourceAuthStatusPayload(resolveSourceSecretStore().getStatus(sourceId)))
            } catch (err: Exception) {
                safeReject(call, "Failed to read source auth status", err)
            }
        }
    }

    @PluginMethod
    fun saveSourceCookie(call: PluginCall) {
        val sourceId = call.getString("sourceId")?.trim().orEmpty()
        val cookie = call.getString("cookie") ?: ""
        if (resolveSourceHttpProxy().registry.get(sourceId) == null) {
            call.reject("Unsupported source id")
            return
        }
        submitIoTask(call, "Failed to save source cookie") {
            try {
                val status = performSaveSourceCookie(sourceId, cookie)
                safeResolve(call, buildSourceAuthStatusPayload(status))
            } catch (err: Exception) {
                safeReject(call, "Failed to save source cookie", err)
            }
        }
    }

    @PluginMethod
    fun clearSourceAuth(call: PluginCall) {
        val sourceId = call.getString("sourceId")?.trim().orEmpty()
        val policy = resolveSourceHttpProxy().registry.get(sourceId)
        if (policy == null) {
            call.reject("Unsupported source id")
            return
        }
        submitIoTask(call, "Failed to clear source auth") {
            try {
                val status = performClearSourceAuth(sourceId)
                val payload = buildSourceAuthStatusPayload(status)
                runOnMainThread {
                    val clearOverride = clearPolicyCookiesOverride
                    if (clearOverride != null) {
                        clearOverride.invoke(policy.sourceId)
                    } else {
                        SourceWebViewLoginDialog.clearPolicyCookies(policy)
                    }
                    safeResolve(call, payload)
                }
            } catch (err: Exception) {
                safeReject(call, "Failed to clear source auth", err)
            }
        }
    }

    @PluginMethod
    fun openSourceWebLogin(call: PluginCall) {
        val sourceId = call.getString("sourceId")?.trim().orEmpty()
        val rawInitialUrl = call.getString("initialUrl")?.trim()
        val preferEmbeddedWebView = call.getBoolean("preferEmbeddedWebView") ?: false
        val proxy = resolveSourceHttpProxy()
        val policy = proxy.registry.get(sourceId)
        if (policy == null) {
            call.reject("Unsupported source id")
            return
        }
        val safeInitialUrl = rawInitialUrl?.takeIf {
            SourceWebViewLoginDialog.isVerificationUrlForSource(sourceId, it, proxy.registry)
        }
        val act = resolveActivity()
        if (act == null || act.isFinishing || act.isDestroyed) {
            call.reject("Android activity is not available for WebView login")
            return
        }
        when (
            SoundCloudOAuthManager.resolveWebLoginRoute(
                sourceId = sourceId,
                hasSafeInitialUrl = safeInitialUrl != null,
                preferEmbeddedWebView = preferEmbeddedWebView,
                isOAuthConfigured = soundCloudOAuthManager.isConfigured(),
            )
        ) {
            top.izuna.foliamajor.android.source.SoundCloudWebLoginRoute.OAUTH_CUSTOM_TABS -> {
                startSoundCloudCustomTabsOAuth(act, call)
                return
            }
            top.izuna.foliamajor.android.source.SoundCloudWebLoginRoute.OAUTH_NOT_CONFIGURED -> {
                resolveSoundCloudOAuthCall(
                    call = call,
                    status = "failed",
                    errorCode = BrowserLaunchResult.ERROR_NOT_CONFIGURED,
                )
                return
            }
            top.izuna.foliamajor.android.source.SoundCloudWebLoginRoute.EMBEDDED_WEBVIEW -> Unit
        }
        prepareEmbeddedWebLogin(sourceId)
        val resolvedOnce = AtomicBoolean(false)
        act.runOnUiThread {
            if (act.isFinishing || act.isDestroyed) {
                if (resolvedOnce.compareAndSet(false, true)) {
                    call.reject("Android activity is not available for WebView login")
                }
                return@runOnUiThread
            }
            SourceWebViewLoginDialog.dismissActive()
            val loginDialog = SourceWebViewLoginDialog(
                activity = act,
                policy = policy,
                secretStore = resolveSourceSecretStore(),
                initialUrl = safeInitialUrl,
                clearExistingCookies = safeInitialUrl == null,
                ioExecutor = pluginIoExecutor,
            ) { authenticated, cancelled ->
                if (!resolvedOnce.compareAndSet(false, true)) return@SourceWebViewLoginDialog
                submitIoTask(call, "Failed to read source auth status") {
                    val secretStore = resolveSourceSecretStore()
                    if (authenticated && sourceId.equals(SoundCloudOAuthManager.SOURCE_ID, ignoreCase = true)) {
                        secretStore.clearOAuthMetadata(sourceId)
                    }
                    val status = secretStore.getStatus(sourceId)
                    val payload = buildSourceAuthStatusPayload(status).apply {
                        put("status", when {
                            authenticated -> "authenticated"
                            cancelled -> "cancelled"
                            else -> "failed"
                        })
                    }
                    safeResolve(call, payload)
                }
            }
            loginDialog.show()
        }
    }

    internal fun performSaveSourceCookie(
        sourceId: String,
        cookie: String,
        secretStore: AndroidSourceSecretStore = resolveSourceSecretStore(),
        oauthManager: SoundCloudOAuthManager? = null,
        onCancelledOAuthCall: (PluginCall) -> Unit = { prev ->
            resolveSoundCloudOAuthCall(prev, status = "cancelled")
        },
    ): SourceCredentialStatus {
        val cleanSourceId = sourceId.trim()
        val isSoundCloud = cleanSourceId.equals(SoundCloudOAuthManager.SOURCE_ID, ignoreCase = true)
        val targetOAuthManager = if (isSoundCloud) (oauthManager ?: soundCloudOAuthManager) else null
        if (isSoundCloud) {
            clearPendingSoundCloudOAuthState(
                oauthManager = targetOAuthManager!!,
                offloadIo = false,
                onCancelledOAuthCall = onCancelledOAuthCall,
            )
            secretStore.clearOAuthMetadata(cleanSourceId)
        }
        return try {
            secretStore.saveCookie(cleanSourceId, cookie)
        } finally {
            targetOAuthManager?.invalidateInFlightRefresh()
        }
    }

    internal fun performClearSourceAuth(
        sourceId: String,
        secretStore: AndroidSourceSecretStore = resolveSourceSecretStore(),
        oauthManager: SoundCloudOAuthManager? = null,
        onCancelledOAuthCall: (PluginCall) -> Unit = { prev ->
            resolveSoundCloudOAuthCall(prev, status = "cancelled")
        },
        clearWebViewCookies: () -> Unit = {},
    ): SourceCredentialStatus {
        val cleanSourceId = sourceId.trim()
        val status = secretStore.clearCookie(cleanSourceId)
        if (cleanSourceId.equals(SoundCloudOAuthManager.SOURCE_ID, ignoreCase = true)) {
            val targetOAuthManager = oauthManager ?: soundCloudOAuthManager
            targetOAuthManager.invalidateInFlightRefresh()
            clearPendingSoundCloudOAuthState(
                oauthManager = targetOAuthManager,
                offloadIo = false,
                onCancelledOAuthCall = onCancelledOAuthCall,
            )
        }
        clearWebViewCookies()
        return status
    }

    internal fun prepareEmbeddedWebLogin(
        sourceId: String,
        oauthManager: SoundCloudOAuthManager? = null,
        onCancelledOAuthCall: (PluginCall) -> Unit = { prev ->
            resolveSoundCloudOAuthCall(prev, status = "cancelled")
        },
    ): Boolean {
        val cleanSourceId = sourceId.trim()
        if (!cleanSourceId.equals(SoundCloudOAuthManager.SOURCE_ID, ignoreCase = true)) {
            return false
        }
        clearPendingSoundCloudOAuthState(
            oauthManager = oauthManager ?: soundCloudOAuthManager,
            offloadIo = isOnMainThread(),
            onCancelledOAuthCall = onCancelledOAuthCall,
        )
        return true
    }

    internal fun setPendingSoundCloudOAuthCallForTest(
        call: PluginCall?,
        launchedAtMs: Long = currentTimeMs(),
    ) {
        synchronized(oauthLock) {
            pendingSoundCloudOAuthCall = call
            soundCloudOAuthSessionToken++
            if (call != null) {
                soundCloudOAuthPhase = SoundCloudOAuthPhase.AWAITING_CALLBACK
                soundCloudOAuthLaunchedAtMs = launchedAtMs
            } else {
                soundCloudOAuthPhase = SoundCloudOAuthPhase.IDLE
                soundCloudOAuthLaunchedAtMs = 0L
            }
        }
    }

    internal fun currentSoundCloudOAuthPhaseForTest(): SoundCloudOAuthPhase =
        synchronized(oauthLock) { soundCloudOAuthPhase }

    internal fun hasPendingSoundCloudOAuthCall(): Boolean =
        synchronized(oauthLock) { pendingSoundCloudOAuthCall != null }

    private fun clearPendingSoundCloudOAuthState(
        oauthManager: SoundCloudOAuthManager,
        offloadIo: Boolean,
        onCancelledOAuthCall: (PluginCall) -> Unit,
    ) {
        cancelOAuthResumeTimeout()
        val cancelledCall = synchronized(oauthLock) {
            val prev = pendingSoundCloudOAuthCall
            pendingSoundCloudOAuthCall = null
            soundCloudOAuthPhase = SoundCloudOAuthPhase.IDLE
            soundCloudOAuthSessionToken++
            prev
        }
        val cleanupTask = Runnable {
            oauthManager.clearPendingSession()
            cancelledCall?.let(onCancelledOAuthCall)
        }
        if (offloadIo) {
            submitIoTask(null) { cleanupTask.run() }
        } else {
            cleanupTask.run()
        }
    }

    private fun startSoundCloudCustomTabsOAuth(act: android.app.Activity, call: PluginCall) {
        cancelOAuthResumeTimeout()
        val supersededCall = synchronized(oauthLock) {
            val prev = pendingSoundCloudOAuthCall
            pendingSoundCloudOAuthCall = call
            soundCloudOAuthPhase = SoundCloudOAuthPhase.AWAITING_CALLBACK
            soundCloudOAuthSessionToken++
            soundCloudOAuthLaunchedAtMs = currentTimeMs()
            prev
        }
        supersededCall?.let { prev ->
            resolveSoundCloudOAuthCall(prev, status = "cancelled")
        }
        val oauthManager = resolveSoundCloudOAuthManager()
        submitNetworkTask(call, "OAuth authorization cancelled") {
            val stillActiveBeforeBegin = synchronized(oauthLock) { pendingSoundCloudOAuthCall === call }
            if (!stillActiveBeforeBegin) {
                return@submitNetworkTask
            }
            val authorizeUrl = try {
                oauthManager.beginAuthorization()
            } catch (_: Exception) {
                null
            }
            if (authorizeUrl.isNullOrBlank()) {
                val failedCall = takePendingSoundCloudOAuthCallIfSame(call)
                val failureCode = if (!oauthManager.isConfigured()) {
                    BrowserLaunchResult.ERROR_NOT_CONFIGURED
                } else {
                    "oauth_failed"
                }
                failedCall?.let {
                    oauthManager.clearPendingSession()
                    resolveSoundCloudOAuthCall(it, status = "failed", errorCode = failureCode)
                }
                return@submitNetworkTask
            }
            act.runOnUiThread {
                if (isDestroyed.get()) return@runOnUiThread
                val stillActive = synchronized(oauthLock) { pendingSoundCloudOAuthCall === call }
                if (!stillActive) {
                    val shouldClearOrphan = synchronized(oauthLock) { pendingSoundCloudOAuthCall == null }
                    if (shouldClearOrphan) {
                        submitIoTask(null) { oauthManager.clearPendingSession() }
                    }
                    return@runOnUiThread
                }
                if (act.isFinishing || act.isDestroyed) {
                    val failedCall = takePendingSoundCloudOAuthCallIfSame(call)
                    failedCall?.let {
                        submitIoTask(it) {
                            oauthManager.clearPendingSession()
                            resolveSoundCloudOAuthCall(it, status = "failed", errorCode = "oauth_failed")
                        }
                    }
                    return@runOnUiThread
                }
                val launchResult = CustomTabsLauncher.openUrlDetailed(act, authorizeUrl)
                if (!launchResult.launched) {
                    val failedCall = takePendingSoundCloudOAuthCallIfSame(call)
                    failedCall?.let {
                        val recoveryUrl = launchResult.url.ifBlank { authorizeUrl }
                        submitIoTask(it) {
                            if (recoveryUrl.isBlank()) {
                                oauthManager.clearPendingSession()
                            }
                            resolveSoundCloudOAuthCall(
                                call = it,
                                status = "failed",
                                errorCode = launchResult.errorCode ?: BrowserLaunchResult.ERROR_NO_BROWSER_AVAILABLE,
                                browserPackage = launchResult.browserPackage,
                                recoveryUrl = recoveryUrl,
                            )
                        }
                    }
                }
            }
        }
    }

    private fun takePendingSoundCloudOAuthCallIfSame(call: PluginCall): PluginCall? =
        synchronized(oauthLock) {
            if (pendingSoundCloudOAuthCall === call) {
                pendingSoundCloudOAuthCall = null
                soundCloudOAuthPhase = SoundCloudOAuthPhase.IDLE
                soundCloudOAuthSessionToken++
                call
            } else {
                null
            }
        }

    private fun resolveSoundCloudOAuthCall(
        call: PluginCall,
        status: String,
        errorCode: String? = null,
        errorMessage: String? = null,
        browserPackage: String? = null,
        recoveryUrl: String? = null,
    ) {
        if (isDestroyed.get()) return
        val resolveTask = {
            val credStatus = resolveSourceSecretStore().getStatus(SoundCloudOAuthManager.SOURCE_ID)
            val payload = buildSourceAuthStatusPayload(credStatus).apply {
                put("status", status)
                if (!errorCode.isNullOrBlank()) {
                    put("errorCode", errorCode)
                }
                if (!errorMessage.isNullOrBlank()) {
                    put("errorMessage", errorMessage)
                }
                if (browserPackage != null) {
                    put("browserPackage", browserPackage)
                } else if (!errorCode.isNullOrBlank()) {
                    put("browserPackage", JSObject.NULL)
                }
                if (!recoveryUrl.isNullOrBlank()) {
                    put("url", recoveryUrl)
                }
            }
            safeResolve(call, payload)
        }
        if (isOnMainThread()) {
            submitIoTask(call, "OAuth authorization cancelled", resolveTask)
        } else {
            resolveTask()
        }
    }

    private fun cancelOAuthResumeTimeout() {
        val runnable = synchronized(oauthLock) {
            val existing = oauthResumeCancelRunnable
            oauthResumeCancelRunnable = null
            existing
        }
        if (runnable != null) {
            removeMainHandlerCallback(runnable)
        }
    }

    /**
     * Called when MainActivity regains focus without an incoming OAuth redirect Intent.
     * After a short grace period (allowing `onNewIntent` to win if arriving), resolves any
     * abandoned Chrome Custom Tabs OAuth JS call as cancelled so UI never hangs, while keeping
     * the persisted PKCE session valid until its configured TTL expires.
     */
    fun onHostResumed() {
        val shouldScheduleCancel = synchronized(oauthLock) {
            soundCloudOAuthPhase == SoundCloudOAuthPhase.AWAITING_CALLBACK &&
                pendingSoundCloudOAuthCall != null &&
                (currentTimeMs() - soundCloudOAuthLaunchedAtMs) >= 300L
        }
        if (!shouldScheduleCancel) return
        cancelOAuthResumeTimeout()
        val task = Runnable {
            val abandoned = synchronized(oauthLock) {
                if (soundCloudOAuthPhase != SoundCloudOAuthPhase.AWAITING_CALLBACK) {
                    oauthResumeCancelRunnable = null
                    return@synchronized null
                }
                val pending = pendingSoundCloudOAuthCall
                pendingSoundCloudOAuthCall = null
                soundCloudOAuthPhase = SoundCloudOAuthPhase.IDLE
                soundCloudOAuthSessionToken++
                oauthResumeCancelRunnable = null
                pending
            }
            if (abandoned != null) {
                resolveSoundCloudOAuthCall(abandoned, status = "cancelled")
            }
        }
        val scheduled = synchronized(oauthLock) {
            if (soundCloudOAuthPhase != SoundCloudOAuthPhase.AWAITING_CALLBACK) {
                false
            } else {
                oauthResumeCancelRunnable = task
                true
            }
        }
        if (scheduled) {
            postDelayedToMainHandler(task, 650L)
        }
    }

    /** Exchanges a SoundCloud OAuth redirect callback URI for an access/refresh token pair off the UI thread. */
    fun handleIncomingSoundCloudOAuthCallback(rawCallbackUrl: String) {
        if (isDestroyed.get()) return
        cancelOAuthResumeTimeout()
        val sessionToken = synchronized(oauthLock) {
            if (soundCloudOAuthPhase == SoundCloudOAuthPhase.EXCHANGING_TOKEN) {
                return
            }
            soundCloudOAuthPhase = SoundCloudOAuthPhase.EXCHANGING_TOKEN
            soundCloudOAuthSessionToken
        }
        val oauthManager = resolveSoundCloudOAuthManager()
        val submitted = submitNetworkTask(null, "OAuth authorization cancelled") {
            val result = oauthManager.completeAuthorizationFromUrl(rawCallbackUrl)
            if (isDestroyed.get()) {
                synchronized(oauthLock) {
                    if (soundCloudOAuthSessionToken == sessionToken) {
                        pendingSoundCloudOAuthCall = null
                        soundCloudOAuthPhase = SoundCloudOAuthPhase.IDLE
                    }
                }
                return@submitNetworkTask
            }
            if (shouldIgnoreSoundCloudOAuthCallbackResult(result)) {
                synchronized(oauthLock) {
                    if (soundCloudOAuthSessionToken == sessionToken &&
                        soundCloudOAuthPhase == SoundCloudOAuthPhase.EXCHANGING_TOKEN
                    ) {
                        soundCloudOAuthPhase = if (pendingSoundCloudOAuthCall != null) {
                            SoundCloudOAuthPhase.AWAITING_CALLBACK
                        } else {
                            SoundCloudOAuthPhase.IDLE
                        }
                    }
                }
                return@submitNetworkTask
            }
            postToMainHandler(Runnable {
                if (isDestroyed.get()) return@Runnable
                cancelOAuthResumeTimeout()
                val (matchedSession, pendingCall) = synchronized(oauthLock) {
                    if (soundCloudOAuthSessionToken != sessionToken) {
                        return@synchronized false to null
                    }
                    val current = pendingSoundCloudOAuthCall
                    pendingSoundCloudOAuthCall = null
                    soundCloudOAuthPhase = SoundCloudOAuthPhase.IDLE
                    true to current
                }
                if (!matchedSession) return@Runnable
                when (result) {
                    is SoundCloudOAuthExchangeResult.Success -> {
                        if (pendingCall != null) {
                            resolveSoundCloudOAuthCall(pendingCall, status = "authenticated")
                        } else {
                            emitSourceAuthChanged(SoundCloudOAuthManager.SOURCE_ID, true)
                        }
                    }
                    is SoundCloudOAuthExchangeResult.Failure -> {
                        val outcome = if (result.code.equals("access_denied", ignoreCase = true)) {
                            "cancelled"
                        } else {
                            "failed"
                        }
                        val normalizedErrorCode = if (outcome == "failed") {
                            mapSoundCloudOAuthFailureCode(result.code)
                        } else {
                            null
                        }
                        pendingCall?.let {
                            resolveSoundCloudOAuthCall(
                                call = it,
                                status = outcome,
                                errorCode = normalizedErrorCode,
                                errorMessage = if (outcome == "failed") result.message else null,
                            )
                        }
                    }
                }
            })
        }
        if (!submitted) {
            val failedCall = synchronized(oauthLock) {
                if (soundCloudOAuthSessionToken == sessionToken) {
                    val current = pendingSoundCloudOAuthCall
                    pendingSoundCloudOAuthCall = null
                    soundCloudOAuthPhase = SoundCloudOAuthPhase.IDLE
                    current
                } else {
                    null
                }
            }
            failedCall?.let {
                if (isDestroyed.get()) {
                    try {
                        it.reject("OAuth authorization cancelled")
                    } catch (_: Exception) {
                        // Ignore if bridge is already torn down.
                    }
                } else {
                    resolveSoundCloudOAuthCall(it, status = "failed", errorCode = "oauth_failed")
                }
            }
        }
    }

    private fun mapSoundCloudOAuthFailureCode(rawCode: String): String {
        val normalized = rawCode.trim().lowercase(Locale.US)
        return when {
            normalized == "not-configured" -> BrowserLaunchResult.ERROR_NOT_CONFIGURED
            normalized.startsWith("http-") ||
                normalized == "network" ||
                normalized == "invalid-token-response" -> "token_exchange_failed"
            else -> "oauth_failed"
        }
    }

    /** Routes a verification link shared to Folia via Android ACTION_SEND into the active or fresh login dialog. */
    fun handleIncomingVerificationLink(link: DetectedVerificationLink) {
        if (isDestroyed.get()) return
        val act = activity
        if (act == null || act.isFinishing || act.isDestroyed) return
        val policy = resolveSourceHttpProxy().registry.get(link.sourceId) ?: return
        prepareEmbeddedWebLogin(link.sourceId)
        act.runOnUiThread {
            if (isDestroyed.get() || act.isFinishing || act.isDestroyed) return@runOnUiThread
            val current = SourceWebViewLoginDialog.activeDialog
            if (current != null && current.isAttachedTo(act) && current.isHostAlive() && current.sourceId == link.sourceId) {
                current.loadVerificationUrl(link.url)
                return@runOnUiThread
            }
            if (current != null) {
                current.dismiss()
            }
            val loginDialog = SourceWebViewLoginDialog(
                activity = act,
                policy = policy,
                secretStore = resolveSourceSecretStore(),
                initialUrl = link.url,
                clearExistingCookies = false,
                ioExecutor = pluginIoExecutor,
            ) { authenticated, _ ->
                if (authenticated) {
                    if (link.sourceId.equals(SoundCloudOAuthManager.SOURCE_ID, ignoreCase = true)) {
                        submitIoTask(null) { resolveSourceSecretStore().clearOAuthMetadata(link.sourceId) }
                    }
                    emitSourceAuthChanged(link.sourceId, true)
                }
            }
            loginDialog.show()
        }
    }

    private fun emitSourceAuthChanged(sourceId: String, authenticated: Boolean) {
        if (isDestroyed.get()) return
        val seq = nextSourceAuthChangedSeq()
        val payload = JSObject().apply {
            put("sourceId", sourceId)
            put("authenticated", authenticated)
            put("seq", seq)
        }
        val script = buildSourceAuthChangedDispatchScript(sourceId, authenticated, seq)
        val deliver = Runnable {
            if (isDestroyed.get()) return@Runnable
            try {
                bridge?.webView?.evaluateJavascript(script, null)
            } catch (_: Exception) {
                // Fall through to Capacitor listener channel.
            }
            try {
                notifyListeners("sourceAuthChanged", payload, true)
            } catch (_: Exception) {
                // Ignore if bridge is tearing down.
            }
        }
        if (isOnMainThread()) {
            deliver.run()
        } else {
            postToMainHandler(deliver)
        }
    }

    private fun isPackageInstalled(packageName: String): Boolean {
        return try {
            val infoOverride = packageInfoOverride
            if (infoOverride != null) {
                infoOverride.invoke(packageName)
                return true
            }
            val pm = resolvePackageManager()
            if (isAtLeastSdk(Build.VERSION_CODES.TIRAMISU, sdkIntProvider)) {
                pm.getPackageInfo(packageName, PackageManager.PackageInfoFlags.of(0))
            } else {
                @Suppress("DEPRECATION")
                pm.getPackageInfo(packageName, 0)
            }
            true
        } catch (_: Exception) {
            false
        }
    }

    @PluginMethod
    fun getSourceExternalApps(call: PluginCall) {
        submitIoTask(call, "Failed to inspect installed source apps") {
            try {
                val result = JSObject()
                for (entry in SourceExternalAppRegistry.all()) {
                    val info = JSObject().apply {
                        put("sourceId", entry.sourceId)
                        put("packageName", entry.packageName)
                        put("loginUrl", entry.loginUrl)
                        put("installed", isPackageInstalled(entry.packageName))
                    }
                    result.put(entry.sourceId, info)
                }
                safeResolve(call, result)
            } catch (err: Exception) {
                safeReject(call, "Failed to inspect installed source apps", err)
            }
        }
    }

    @PluginMethod
    fun openOfficialSourceApp(call: PluginCall) {
        val sourceId = call.getString("sourceId")?.trim().orEmpty()
        val entry = SourceExternalAppRegistry.get(sourceId)
        if (entry == null) {
            call.reject("Unsupported source id")
            return
        }
        submitIoTask(call, "Failed to open official source app") {
            val launchIntent = try {
                resolvePackageManager().getLaunchIntentForPackage(entry.packageName)
            } catch (err: Exception) {
                safeReject(call, "Failed to open official source app", err)
                return@submitIoTask
            }
            if (launchIntent == null) {
                safeResolve(call, JSObject().apply {
                    put("launched", false)
                    put("installed", false)
                    put("packageName", entry.packageName)
                })
                return@submitIoTask
            }
            runOnMainThread {
                try {
                    launchIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    launchActivity(launchIntent)
                    safeResolve(call, JSObject().apply {
                        put("launched", true)
                        put("installed", true)
                        put("packageName", entry.packageName)
                    })
                } catch (err: Exception) {
                    safeReject(call, "Failed to open official source app", err)
                }
            }
        }
    }

    internal fun emitLocalScanProgress(active: Boolean, folderName: String, completedSongs: Int, totalSongs: Int) {
        if (isDestroyed.get()) return
        val payload = JSObject().apply {
            put("active", active)
            put("folderName", folderName)
            put("completedSongs", completedSongs)
            put("totalSongs", totalSongs)
        }
        val script = buildLocalScanProgressDispatchScript(active, folderName, completedSongs, totalSongs)
        val deliver = Runnable {
            if (isDestroyed.get()) return@Runnable
            try {
                bridge?.webView?.evaluateJavascript(script, null)
            } catch (_: Exception) {
                // Fall through to Capacitor listener channel.
            }
            try {
                notifyListeners("localLibraryScanProgress", payload, false)
            } catch (_: Exception) {
                // Ignore if bridge is tearing down.
            }
        }
        runOnMainThread { deliver.run() }
    }

    @PluginMethod
    fun pickLocalDirectory(call: PluginCall) {
        val intent = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).apply {
            addFlags(
                Intent.FLAG_GRANT_READ_URI_PERMISSION or
                    Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION or
                    Intent.FLAG_GRANT_PREFIX_URI_PERMISSION,
            )
        }
        try {
            launchActivityForResult(call, intent, "handlePickLocalDirectoryResult")
        } catch (_: ActivityNotFoundException) {
            safeResolve(call, JSObject().apply {
                put("status", "failed")
                put("reason", "picker-unavailable")
                put("message", "Android document tree picker is unavailable on this device")
            })
        } catch (err: Exception) {
            safeResolve(call, JSObject().apply {
                put("status", "failed")
                put("reason", "picker-failed")
                put("message", err.message ?: "Failed to open Android folder picker")
            })
        }
    }

    @ActivityCallback
    private fun handlePickLocalDirectoryResult(call: PluginCall?, result: ActivityResult) {
        if (call == null) return
        val treeUri = result.data?.data
        if (result.resultCode != Activity.RESULT_OK || treeUri == null) {
            safeResolve(call, JSObject().apply {
                put("status", "cancelled")
            })
            return
        }
        submitIoTask(call = call, rejectedMessage = "Plugin is destroyed") {
            try {
                val library = resolveSafLocalLibrary()
                val persisted = library.persistTreePermission(treeUri)
                if (!persisted) {
                    safeResolve(call, JSObject().apply {
                        put("status", "failed")
                        put("reason", "persist-failed")
                        put("persisted", false)
                        put("message", "Android did not grant persistable folder permission")
                    })
                    return@submitIoTask
                }
                val displayName = library.resolveTreeDisplayName(treeUri)
                safeResolve(call, JSObject().apply {
                    put("status", "selected")
                    put("treeUri", treeUri.toString())
                    put("displayName", displayName)
                    put("persisted", true)
                })
            } catch (err: Exception) {
                safeResolve(call, JSObject().apply {
                    put("status", "failed")
                    put("reason", "persist-failed")
                    put("persisted", false)
                    put("message", err.message ?: "Failed to persist folder permission")
                })
            }
        }
    }

    @PluginMethod
    fun listLocalDirectories(call: PluginCall) {
        submitIoTask(call = call, rejectedMessage = "Plugin is destroyed") {
            try {
                val dirs = resolveSafLocalLibrary().listAuthorizedDirectories()
                val arr = JSArray()
                for (dir in dirs) {
                    arr.put(JSObject().apply {
                        put("treeUri", dir.treeUri)
                        put("displayName", dir.displayName)
                        put("readable", dir.readable)
                    })
                }
                safeResolve(call, JSObject().apply {
                    put("directories", arr)
                })
            } catch (err: Exception) {
                safeReject(call, "Failed to list authorized local directories", err)
            }
        }
    }

    @PluginMethod
    fun checkLocalDirectoryPermission(call: PluginCall) {
        val treeUri = call.getString("treeUri")?.trim().orEmpty()
        if (treeUri.isEmpty()) {
            safeResolve(call, JSObject().apply {
                put("granted", false)
                put("readable", false)
                put("displayName", "")
            })
            return
        }
        submitIoTask(call = call, rejectedMessage = "Plugin is destroyed") {
            try {
                val info = resolveSafLocalLibrary().checkTreePermission(treeUri)
                safeResolve(call, JSObject().apply {
                    put("granted", info.readable)
                    put("readable", info.readable)
                    put("displayName", info.displayName)
                })
            } catch (err: Exception) {
                safeReject(call, "Failed to check local directory permission", err)
            }
        }
    }

    @PluginMethod
    fun releaseLocalDirectory(call: PluginCall) {
        val treeUri = call.getString("treeUri")?.trim().orEmpty()
        if (treeUri.isEmpty()) {
            safeResolve(call, JSObject().apply { put("released", false) })
            return
        }
        submitIoTask(call = call, rejectedMessage = "Plugin is destroyed") {
            try {
                val released = resolveSafLocalLibrary().releaseTreePermission(treeUri)
                safeResolve(call, JSObject().apply { put("released", released) })
            } catch (err: Exception) {
                safeReject(call, "Failed to release local directory permission", err)
            }
        }
    }

    @PluginMethod
    fun scanLocalDirectory(call: PluginCall) {
        val treeUri = call.getString("treeUri")?.trim().orEmpty()
        if (treeUri.isEmpty()) {
            safeReject(call, "treeUri is required")
            return
        }
        val rootFolderName = call.getString("rootFolderName")?.trim()
        val ignoredFolderPaths = LinkedHashSet<String>()
        val rawIgnored = call.getArray("ignoredFolderPaths")
        if (rawIgnored != null) {
            for (i in 0 until rawIgnored.length()) {
                val path = rawIgnored.optString(i, "").trim()
                if (path.isNotEmpty()) ignoredFolderPaths.add(path)
            }
        }
        val knownSignatures = LinkedHashMap<String, String>()
        val rawKnown = call.getObject("knownSignatures")
        if (rawKnown != null) {
            val keys = rawKnown.keys()
            while (keys.hasNext()) {
                val key = keys.next()
                val value = rawKnown.optString(key, "")
                if (value.isNotEmpty()) knownSignatures[key] = value
            }
        }

        submitIoTask(call = call, rejectedMessage = "Plugin is destroyed") {
            var activeFolder = rootFolderName.orEmpty()
            var lastCompleted = 0
            var lastTotal = 0
            try {
                val result = resolveSafLocalLibrary().scanTree(
                    treeUriString = treeUri,
                    rootFolderNameOverride = rootFolderName,
                    ignoredFolderPaths = ignoredFolderPaths,
                    knownSignatures = knownSignatures,
                    isCancelled = { isDestroyed.get() || Thread.currentThread().isInterrupted },
                ) { completed, total, folder ->
                    activeFolder = folder
                    lastCompleted = completed
                    lastTotal = total
                    emitLocalScanProgress(true, folder, completed, total)
                }
                if (isDestroyed.get()) return@submitIoTask
                emitLocalScanProgress(false, result.rootFolderName, result.audioTracks.size, result.audioTracks.size)

                val filesArr = JSArray()
                for (file in result.files) {
                    filesArr.put(JSObject().apply {
                        put("name", file.name)
                        put("relativePath", file.relativePath)
                        put("kind", file.kind)
                        put("size", file.size)
                        put("lastModified", file.lastModified)
                        put("documentUri", file.documentUri)
                        put("mimeType", file.mimeType)
                    })
                }

                val tracksArr = JSArray()
                for (track in result.audioTracks) {
                    tracksArr.put(JSObject().apply {
                        put("documentUri", track.documentUri)
                        put("fileName", track.fileName)
                        put("folderName", track.folderName)
                        put("relativePath", track.relativePath)
                        put("size", track.size)
                        put("lastModified", track.lastModified)
                        put("mimeType", track.mimeType)
                        put("reused", track.reused)
                        put("durationMs", track.durationMs)
                        put("bitrate", track.bitrate)
                        if (track.title != null) put("title", track.title)
                        if (track.artist != null) put("artist", track.artist)
                        if (track.albumArtist != null) put("albumArtist", track.albumArtist)
                        if (track.album != null) put("album", track.album)
                        if (track.trackNumber != null) put("trackNumber", track.trackNumber)
                        if (track.discNumber != null) put("discNumber", track.discNumber)
                        put("hasEmbeddedCover", track.hasEmbeddedCover)
                    })
                }

                val lyricsArr = JSArray()
                for (lyric in result.lyrics) {
                    lyricsArr.put(JSObject().apply {
                        put("name", lyric.name)
                        put("relativePath", lyric.relativePath)
                        put("kind", lyric.kind)
                        put("size", lyric.size)
                        put("lastModified", lyric.lastModified)
                        put("documentUri", lyric.documentUri)
                    })
                }

                val coversArr = JSArray()
                for (cover in result.covers) {
                    coversArr.put(JSObject().apply {
                        put("name", cover.name)
                        put("relativePath", cover.relativePath)
                        put("folderName", cover.folderName)
                        put("size", cover.size)
                        put("lastModified", cover.lastModified)
                        put("documentUri", cover.documentUri)
                        put("mimeType", cover.mimeType)
                    })
                }

                val unreadableArr = JSArray()
                for (path in result.unreadablePaths) {
                    unreadableArr.put(path)
                }

                safeResolve(call, JSObject().apply {
                    put("treeUri", result.treeUri)
                    put("rootFolderName", result.rootFolderName)
                    put("relevantFileCount", result.relevantFileCount)
                    put("ignoreRuleCount", result.ignoreRuleCount)
                    put("unreadablePaths", unreadableArr)
                    put("files", filesArr)
                    put("audioTracks", tracksArr)
                    put("lyrics", lyricsArr)
                    put("covers", coversArr)
                })
            } catch (_: CancellationException) {
                if (!isDestroyed.get() && (lastTotal > 0 || activeFolder.isNotEmpty())) {
                    emitLocalScanProgress(false, activeFolder, lastCompleted, lastTotal)
                }
                safeReject(call, "Local directory scan cancelled")
            } catch (err: Exception) {
                if (!isDestroyed.get() && (lastTotal > 0 || activeFolder.isNotEmpty())) {
                    emitLocalScanProgress(false, activeFolder, lastCompleted, lastTotal)
                }
                safeReject(call, "Failed to scan local directory", err)
            }
        }
    }
}
