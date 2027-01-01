package top.izuna.foliamajor.android

import android.content.ClipData
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.net.Uri
import android.os.PersistableBundle
import androidx.activity.result.ActivityResult
import com.getcapacitor.JSArray
import com.getcapacitor.JSObject
import com.getcapacitor.Plugin
import com.getcapacitor.PluginCall
import com.getcapacitor.PluginMethod
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin
import top.izuna.foliamajor.android.ai.AndroidAiHttpProxy
import top.izuna.foliamajor.android.ai.AndroidKeystoreSecretStore
import top.izuna.foliamajor.android.local.AndroidLocalCoverStore
import top.izuna.foliamajor.android.local.SafLocalLibraryClient
import top.izuna.foliamajor.android.media.AudioInterruptionEvent
import top.izuna.foliamajor.android.media.MediaPlaybackService
import top.izuna.foliamajor.android.media.MediaPlaybackStateSnapshot
import top.izuna.foliamajor.android.media.RecentPlaybackTrack
import top.izuna.foliamajor.android.media.SleepTimerExpiredEvent
import top.izuna.foliamajor.android.netease.NeteaseBridge
import top.izuna.foliamajor.android.source.AndroidSourceHttpProxy
import top.izuna.foliamajor.android.source.AndroidSourceSecretStore
import top.izuna.foliamajor.android.source.BrowserLaunchResult
import top.izuna.foliamajor.android.source.DetectedVerificationLink
import top.izuna.foliamajor.android.source.SoundCloudOAuthExchangeResult
import top.izuna.foliamajor.android.source.SoundCloudOAuthManager
import top.izuna.foliamajor.android.source.SourceCredentialStatus
import java.io.File
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Native Capacitor bridge thin routing facade exposing Android 14 Foreground MediaPlaybackService controls,
 * true immersive fullscreen system-bar control, live safe-area inset queries/events,
 * keep-screen-on toggle, background lifecycle events, AI/source proxies, staged exports, and SAF local library access.
 */
@CapacitorPlugin(name = "FoliaAndroid")
class FoliaAndroidPlugin : Plugin() {

    companion object {
        const val MEDIA_ACTION_BROWSER_EVENT = PluginMediaBridgeHandler.MEDIA_ACTION_BROWSER_EVENT
        const val SLEEP_TIMER_EXPIRED_BROWSER_EVENT = PluginMediaBridgeHandler.SLEEP_TIMER_EXPIRED_BROWSER_EVENT
        const val AUDIO_INTERRUPTION_BROWSER_EVENT = PluginMediaBridgeHandler.AUDIO_INTERRUPTION_BROWSER_EVENT
        const val NETWORK_CHANGED_BROWSER_EVENT = PluginMediaBridgeHandler.NETWORK_CHANGED_BROWSER_EVENT
        const val BACKGROUND_BROWSER_EVENT = PluginSystemBridgeHandler.BACKGROUND_BROWSER_EVENT
        const val SOURCE_AUTH_CHANGED_BROWSER_EVENT = PluginSourceAuthCoordinator.SOURCE_AUTH_CHANGED_BROWSER_EVENT
        const val LOCAL_SCAN_PROGRESS_BROWSER_EVENT = PluginSafLibraryHandler.LOCAL_SCAN_PROGRESS_BROWSER_EVENT
        const val SYSTEM_THEME_CHANGED_BROWSER_EVENT = PluginSystemBridgeHandler.SYSTEM_THEME_CHANGED_BROWSER_EVENT
        const val EXTERNAL_INTENT_BROWSER_EVENT = PluginSystemBridgeHandler.EXTERNAL_INTENT_BROWSER_EVENT

        @Volatile
        var activeInstance: FoliaAndroidPlugin? = null

        internal const val MAX_PROTECTED_EXTERNAL_AUDIO_IDS: Int = PluginMediaBridgeHandler.MAX_PROTECTED_EXTERNAL_AUDIO_IDS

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

        internal fun setActiveExternalAudioId(stagedId: String?) =
            PluginMediaBridgeHandler.setActiveExternalAudioId(stagedId)

        internal fun setActiveExternalAudioIds(stagedIds: Collection<String>) =
            PluginMediaBridgeHandler.setActiveExternalAudioIds(stagedIds)

        internal fun updateActiveExternalAudioFromMediaState(
            activeMediaId: String?,
            queueMediaIds: Collection<String>,
            queueProvided: Boolean = true,
        ) = PluginMediaBridgeHandler.updateActiveExternalAudioFromMediaState(
            activeMediaId = activeMediaId,
            queueMediaIds = queueMediaIds,
            queueProvided = queueProvided,
        )

        internal fun clearActiveExternalAudioIds() =
            PluginMediaBridgeHandler.clearActiveExternalAudioIds()

        internal fun activePlayingExternalAudioIdSnapshot(): String? =
            PluginMediaBridgeHandler.activePlayingExternalAudioIdSnapshot()

        internal fun activeExternalAudioIdsSnapshot(): Set<String> =
            PluginMediaBridgeHandler.activeExternalAudioIdsSnapshot()

        internal fun isChromiumWebViewCacheDirectory(entry: File): Boolean =
            PluginExportCacheCoordinator.isChromiumWebViewCacheDirectory(entry)

        internal fun isProtectedCacheDirectory(entry: File): Boolean =
            PluginExportCacheCoordinator.isProtectedCacheDirectory(entry)

        internal fun clearAppOwnedCacheDirectory(
            cacheDir: File?,
            activePendingExportIds: Set<String> = emptySet(),
            activeExternalAudioIds: Set<String> = emptySet(),
            nowMs: Long = System.currentTimeMillis(),
            shareProtectionWindowMs: Long = AndroidFileExportHelper.SHARE_PROTECTION_WINDOW_MS,
        ) = PluginExportCacheCoordinator.clearAppOwnedCacheDirectory(
            cacheDir = cacheDir,
            activePendingExportIds = activePendingExportIds,
            activeExternalAudioIds = activeExternalAudioIds,
            nowMs = nowMs,
            shareProtectionWindowMs = shareProtectionWindowMs,
        )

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
        ): ShareExportLaunchSpec = PluginExportCacheCoordinator.resolveShareExportLaunchSpec(
            fileName = fileName,
            mimeType = mimeType,
            contentUriString = contentUriString,
            hasActivity = hasActivity,
            activityIsFinishing = activityIsFinishing,
            activityIsDestroyed = activityIsDestroyed,
        )

        internal fun buildShareExportChooserIntent(
            contentUri: Uri,
            spec: ShareExportLaunchSpec,
        ): Intent = PluginExportCacheCoordinator.buildShareExportChooserIntent(contentUri, spec)

        internal fun nextMediaActionSeq(): Long = PluginMediaBridgeHandler.nextMediaActionSeq()

        internal fun nextSourceAuthChangedSeq(): Long = PluginSourceAuthCoordinator.nextSourceAuthChangedSeq()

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
        ): String = PluginMediaBridgeHandler.buildMediaActionDispatchScript(
            seq = seq,
            action = action,
            positionMs = positionMs,
            closeGeneration = closeGeneration,
            mediaId = mediaId,
            query = query,
            mediaFocus = mediaFocus,
            title = title,
            artist = artist,
            album = album,
            repeatMode = repeatMode,
            shuffleMode = shuffleMode,
        )

        internal fun buildBackgroundStateDispatchScript(isBackground: Boolean): String =
            PluginSystemBridgeHandler.buildBackgroundStateDispatchScript(isBackground)

        internal fun buildAudioInterruptionDispatchScript(event: AudioInterruptionEvent): String =
            PluginMediaBridgeHandler.buildAudioInterruptionDispatchScript(event)

        internal fun buildSleepTimerExpiredDispatchScript(seq: Long, event: SleepTimerExpiredEvent): String =
            PluginMediaBridgeHandler.buildSleepTimerExpiredDispatchScript(seq, event)

        internal fun buildNetworkStateDispatchScript(snapshot: NetworkSnapshot): String =
            PluginMediaBridgeHandler.buildNetworkStateDispatchScript(snapshot)

        internal fun buildSourceAuthChangedDispatchScript(
            sourceId: String,
            authenticated: Boolean,
            seq: Long? = null,
        ): String = PluginSourceAuthCoordinator.buildSourceAuthChangedDispatchScript(sourceId, authenticated, seq)

        internal fun createBoundedExecutor(
            namePrefix: String,
            corePoolSize: Int,
            maxPoolSize: Int,
            queueCapacity: Int = 64,
        ): ThreadPoolExecutor = PluginBridgeRuntime.createBoundedExecutor(
            namePrefix = namePrefix,
            corePoolSize = corePoolSize,
            maxPoolSize = maxPoolSize,
            queueCapacity = queueCapacity,
        )

        internal fun shouldIgnoreSoundCloudOAuthCallbackResult(
            result: SoundCloudOAuthExchangeResult,
        ): Boolean = PluginSourceAuthCoordinator.shouldIgnoreSoundCloudOAuthCallbackResult(result)

        internal fun buildLocalScanProgressDispatchScript(
            active: Boolean,
            folderName: String,
            completedSongs: Int,
            totalSongs: Int,
        ): String = PluginSafLibraryHandler.buildLocalScanProgressDispatchScript(
            active = active,
            folderName = folderName,
            completedSongs = completedSongs,
            totalSongs = totalSongs,
        )

        internal fun parseCssExclusionRects(rawArray: JSArray?): List<CssExclusionRect> =
            PluginSystemBridgeHandler.parseCssExclusionRects(rawArray)
    }

    internal enum class SoundCloudOAuthPhase {
        IDLE,
        AWAITING_CALLBACK,
        EXCHANGING_TOKEN,
    }

    internal val runtime: PluginBridgeRuntime = PluginBridgeRuntime(
        bridgeProvider = { bridge },
        contextProvider = { bridge?.context },
        activityProvider = { bridge?.activity },
        startActivityForResultInvoker = { call, intent, callbackName ->
            startActivityForResult(call, intent, callbackName)
        },
        notifyListenersInvoker = { eventName, payload, retainUntilConsumed ->
            notifyListeners(eventName, payload, retainUntilConsumed)
        },
    )

    internal val mediaBridgeHandler = PluginMediaBridgeHandler(runtime)
    internal val systemBridgeHandler = PluginSystemBridgeHandler(runtime)
    internal val aiBridgeHandler = PluginAiBridgeHandler(runtime)
    internal val exportCacheCoordinator = PluginExportCacheCoordinator(
        runtime = runtime,
        activeExternalAudioIdsProvider = { activeExternalAudioIdsSnapshot() },
    )
    internal val sourceAuthCoordinator = PluginSourceAuthCoordinator(runtime)
    internal val safLibraryHandler = PluginSafLibraryHandler(runtime)
    internal val localCoverHandler = PluginLocalCoverHandler(runtime)

    internal val isDestroyed: AtomicBoolean get() = runtime.isDestroyed
    internal val aiExecutor: ThreadPoolExecutor get() = runtime.aiExecutor
    internal val sourceNetworkExecutor: ThreadPoolExecutor get() = runtime.sourceNetworkExecutor
    internal val neteaseApiExecutor: ThreadPoolExecutor get() = runtime.neteaseApiExecutor
    internal val pluginIoExecutor: ThreadPoolExecutor get() = runtime.pluginIoExecutor
    internal val heavyIoExecutor: ThreadPoolExecutor get() = runtime.heavyIoExecutor
    internal val stagedExportExecutor: ThreadPoolExecutor get() = runtime.stagedExportExecutor
    internal val safScanExecutor: ThreadPoolExecutor get() = runtime.safScanExecutor

    // -------------------------------------------------------------------------
    // Backward-compatible test override hooks (46 internal var proxies).
    // New unit tests should construct domain coordinators directly via DI.
    // -------------------------------------------------------------------------
    internal var aiSecretStoreOverride: AndroidKeystoreSecretStore?
        get() = aiBridgeHandler.aiSecretStoreOverride
        set(value) { aiBridgeHandler.aiSecretStoreOverride = value }
    internal var sourceSecretStoreOverride: AndroidSourceSecretStore?
        get() = sourceAuthCoordinator.sourceSecretStoreOverride
        set(value) { sourceAuthCoordinator.sourceSecretStoreOverride = value }
    internal var aiHttpProxyOverride: AndroidAiHttpProxy?
        get() = aiBridgeHandler.aiHttpProxyOverride
        set(value) { aiBridgeHandler.aiHttpProxyOverride = value }
    internal var sourceHttpProxyOverride: AndroidSourceHttpProxy?
        get() = sourceAuthCoordinator.sourceHttpProxyOverride
        set(value) { sourceAuthCoordinator.sourceHttpProxyOverride = value }
    internal var sdkIntProvider: SdkIntProvider
        get() = runtime.sdkIntProvider
        set(value) { runtime.sdkIntProvider = value }
    internal var settingsIntentFactory: (String) -> Intent
        get() = systemBridgeHandler.settingsIntentFactory
        set(value) { systemBridgeHandler.settingsIntentFactory = value }
    internal var clipboardPrimaryClipSetter: ((ClipData) -> Unit)?
        get() = systemBridgeHandler.clipboardPrimaryClipSetter
        set(value) { systemBridgeHandler.clipboardPrimaryClipSetter = value }
    internal var clipDataFactory: (String, String) -> ClipData
        get() = systemBridgeHandler.clipDataFactory
        set(value) { systemBridgeHandler.clipDataFactory = value }
    internal var sensitiveBundleFactory: () -> PersistableBundle
        get() = systemBridgeHandler.sensitiveBundleFactory
        set(value) { systemBridgeHandler.sensitiveBundleFactory = value }
    internal var safLocalLibraryOverride: SafLocalLibraryClient?
        get() = safLibraryHandler.safLocalLibraryOverride
        set(value) { safLibraryHandler.safLocalLibraryOverride = value }
    internal var localCoverStoreOverride: AndroidLocalCoverStore?
        get() = localCoverHandler.localCoverStoreOverride
        set(value) { localCoverHandler.localCoverStoreOverride = value }
    internal var soundCloudOAuthManagerOverride: SoundCloudOAuthManager?
        get() = sourceAuthCoordinator.soundCloudOAuthManagerOverride
        set(value) { sourceAuthCoordinator.soundCloudOAuthManagerOverride = value }
    internal var mainThreadPosterOverride: ((Runnable) -> Unit)?
        get() = runtime.mainThreadPosterOverride
        set(value) { runtime.mainThreadPosterOverride = value }
    internal var mainThreadDelayedPosterOverride: ((Runnable, Long) -> Unit)?
        get() = runtime.mainThreadDelayedPosterOverride
        set(value) { runtime.mainThreadDelayedPosterOverride = value }
    internal var mainThreadRemoveCallbackOverride: ((Runnable) -> Unit)?
        get() = runtime.mainThreadRemoveCallbackOverride
        set(value) { runtime.mainThreadRemoveCallbackOverride = value }
    internal var mainThreadClearOverride: (() -> Unit)?
        get() = runtime.mainThreadClearOverride
        set(value) { runtime.mainThreadClearOverride = value }
    internal var isOnMainThreadOverride: (() -> Boolean)?
        get() = runtime.isOnMainThreadOverride
        set(value) { runtime.isOnMainThreadOverride = value }
    internal var isChangingConfigurationsOverride: (() -> Boolean)?
        get() = runtime.isChangingConfigurationsOverride
        set(value) { runtime.isChangingConfigurationsOverride = value }
    internal var cacheDirOverride: (() -> File?)?
        get() = runtime.cacheDirOverride
        set(value) { runtime.cacheDirOverride = value }
    internal var exportCleanupSubmitOverride: ((Runnable) -> Unit)?
        get() = exportCacheCoordinator.exportCleanupSubmitOverride
        set(value) { exportCacheCoordinator.exportCleanupSubmitOverride = value }
    internal var clockMsOverride: (() -> Long)?
        get() = runtime.clockMsOverride
        set(value) { runtime.clockMsOverride = value }
    internal var packageManagerOverride: PackageManager?
        get() = runtime.packageManagerOverride
        set(value) { runtime.packageManagerOverride = value }
    internal var packageNameOverride: String?
        get() = runtime.packageNameOverride
        set(value) { runtime.packageNameOverride = value }
    internal var packageInfoOverride: ((String) -> PackageInfo)?
        get() = runtime.packageInfoOverride
        set(value) { runtime.packageInfoOverride = value }
    internal var filesDirOverride: (() -> File?)?
        get() = runtime.filesDirOverride
        set(value) { runtime.filesDirOverride = value }
    internal var startActivityOverride: ((Intent) -> Unit)?
        get() = runtime.startActivityOverride
        set(value) { runtime.startActivityOverride = value }
    internal var startActivityForResultOverride: ((PluginCall, Intent, String) -> Unit)?
        get() = runtime.startActivityForResultOverride
        set(value) { runtime.startActivityForResultOverride = value }
    internal var uriParserOverride: ((String) -> Uri?)?
        get() = systemBridgeHandler.uriParserOverride
        set(value) { systemBridgeHandler.uriParserOverride = value }
    internal var externalUrlLauncherOverride: ((String) -> BrowserLaunchResult)?
        get() = systemBridgeHandler.externalUrlLauncherOverride
        set(value) { systemBridgeHandler.externalUrlLauncherOverride = value }
    internal var clipboardReadOverride: (() -> String)?
        get() = systemBridgeHandler.clipboardReadOverride
        set(value) { systemBridgeHandler.clipboardReadOverride = value }
    internal var clipboardWriteOverride: ((label: String, text: String, sensitive: Boolean) -> Unit)?
        get() = systemBridgeHandler.clipboardWriteOverride
        set(value) { systemBridgeHandler.clipboardWriteOverride = value }
    internal var clearPolicyCookiesOverride: ((String) -> Unit)?
        get() = sourceAuthCoordinator.clearPolicyCookiesOverride
        set(value) { sourceAuthCoordinator.clearPolicyCookiesOverride = value }
    internal var evictCoverCacheOverride: (() -> Unit)?
        get() = exportCacheCoordinator.evictCoverCacheOverride
        set(value) { exportCacheCoordinator.evictCoverCacheOverride = value }
    internal var mediaStateDispatcherOverride: ((MediaPlaybackStateSnapshot) -> Unit)?
        get() = mediaBridgeHandler.mediaStateDispatcherOverride
        set(value) { mediaBridgeHandler.mediaStateDispatcherOverride = value }
    internal var mediaClearDispatcherOverride: (() -> Unit)?
        get() = mediaBridgeHandler.mediaClearDispatcherOverride
        set(value) { mediaBridgeHandler.mediaClearDispatcherOverride = value }
    internal var sleepTimerSetDispatcherOverride: ((deadlineMs: Long, remainingMs: Long, token: String) -> Unit)?
        get() = mediaBridgeHandler.sleepTimerSetDispatcherOverride
        set(value) { mediaBridgeHandler.sleepTimerSetDispatcherOverride = value }
    internal var sleepTimerCancelDispatcherOverride: (() -> Unit)?
        get() = mediaBridgeHandler.sleepTimerCancelDispatcherOverride
        set(value) { mediaBridgeHandler.sleepTimerCancelDispatcherOverride = value }
    internal var systemBarsStateOverride: (() -> SystemBarsState)?
        get() = systemBridgeHandler.systemBarsStateOverride
        set(value) { systemBridgeHandler.systemBarsStateOverride = value }
    internal var immersiveRequestedOverride: (() -> Boolean)?
        get() = systemBridgeHandler.immersiveRequestedOverride
        set(value) { systemBridgeHandler.immersiveRequestedOverride = value }
    internal var setImmersiveModeOverride: ((Boolean, (SystemBarsState) -> Unit) -> Unit)?
        get() = systemBridgeHandler.setImmersiveModeOverride
        set(value) { systemBridgeHandler.setImmersiveModeOverride = value }
    internal var setSystemBarAppearanceOverride: ((Boolean) -> Unit)?
        get() = systemBridgeHandler.setSystemBarAppearanceOverride
        set(value) { systemBridgeHandler.setSystemBarAppearanceOverride = value }
    internal var keepScreenOnOverride: ((Boolean) -> Unit)?
        get() = systemBridgeHandler.keepScreenOnOverride
        set(value) { systemBridgeHandler.keepScreenOnOverride = value }
    internal var moveTaskToBackOverride: (() -> Unit)?
        get() = systemBridgeHandler.moveTaskToBackOverride
        set(value) { systemBridgeHandler.moveTaskToBackOverride = value }
    internal var setBackInterceptionEnabledOverride: ((Boolean) -> Unit)?
        get() = systemBridgeHandler.setBackInterceptionEnabledOverride
        set(value) { systemBridgeHandler.setBackInterceptionEnabledOverride = value }
    internal var setGestureExclusionRectsOverride: ((List<CssExclusionRect>) -> Unit)?
        get() = systemBridgeHandler.setGestureExclusionRectsOverride
        set(value) { systemBridgeHandler.setGestureExclusionRectsOverride = value }
    internal var webViewMemoryTrimOverride: (() -> Unit)?
        get() = exportCacheCoordinator.webViewMemoryTrimOverride
        set(value) { exportCacheCoordinator.webViewMemoryTrimOverride = value }
    internal var getSystemThemeOverride: (() -> SystemThemeSnapshot)?
        get() = systemBridgeHandler.getSystemThemeOverride
        set(value) { systemBridgeHandler.getSystemThemeOverride = value }
    internal var setNativeThemeOverride: ((String?) -> SystemThemeSnapshot)?
        get() = systemBridgeHandler.setNativeThemeOverride
        set(value) { systemBridgeHandler.setNativeThemeOverride = value }
    internal var consumePendingExternalIntentOverride: (() -> ExternalIntentPayload?)?
        get() = systemBridgeHandler.consumePendingExternalIntentOverride
        set(value) { systemBridgeHandler.consumePendingExternalIntentOverride = value }
    internal var systemHealthStatusOverride: (() -> AndroidSystemHealthSnapshot)?
        get() = systemBridgeHandler.systemHealthStatusOverride
        set(value) { systemBridgeHandler.systemHealthStatusOverride = value }
    internal var getLaunchContextOverride: (() -> AndroidLaunchContextSnapshot)?
        get() = systemBridgeHandler.getLaunchContextOverride
        set(value) { systemBridgeHandler.getLaunchContextOverride = value }
    internal var isRestoredFromSavedStateOverride: (() -> Boolean)?
        get() = systemBridgeHandler.isRestoredFromSavedStateOverride
        set(value) { systemBridgeHandler.isRestoredFromSavedStateOverride = value }
    internal var neteaseBridgeOverride: NeteaseBridge? = null

    // -------------------------------------------------------------------------
    // Lifecycle
    // -------------------------------------------------------------------------
    override fun load() {
        super.load()
        runtime.markLoaded()
        mediaBridgeHandler.resetStateForLoad()
        activeInstance = this
        mediaBridgeHandler.registerServiceListeners()
        (runtime.resolveActivity() as? MainActivity)?.consumePendingOAuthCallbackUrl()?.let { pendingUrl ->
            handleIncomingSoundCloudOAuthCallback(pendingUrl)
        }
        (runtime.resolveActivity() as? MainActivity)?.consumePendingVerificationLink()?.let { pending ->
            handleIncomingVerificationLink(pending)
        }
        runtime.resolveCacheDir()?.let { cacheDir ->
            exportCacheCoordinator.scheduleExportCacheCleanup(
                cacheDir = cacheDir,
                activePendingExportIds = exportCacheCoordinator.activePendingExportIdsSnapshot(),
            )
        }
    }

    public override fun handleOnDestroy() {
        runtime.markDestroyed()
        exportCacheCoordinator.handleOnDestroy()
        sourceAuthCoordinator.cancelOAuthResumeTimeout()
        runtime.clearMainHandlerCallbacks()
        sourceAuthCoordinator.handleOnDestroy()
        localCoverHandler.close()
        val isConfigChange = runtime.isActivityChangingConfigurations()
        if (activeInstance === this) {
            if (!isConfigChange) {
                MediaPlaybackService.dispatchClear(runtime.resolveBridgeContext())
            }
            activeInstance = null
            mediaBridgeHandler.detachServiceListeners()
        }
        mediaBridgeHandler.resetStateOnDestroy()
        FoliaHttpClients.cancelByTag(runtime.httpScopeTag)
        runtime.shutdownExecutors()
        super.handleOnDestroy()
    }

    // -------------------------------------------------------------------------
    // Internal / host delegation helpers
    // -------------------------------------------------------------------------
    internal fun submitNetworkTask(
        call: PluginCall? = null,
        rejectedMessage: String = "Plugin is destroyed",
        task: () -> Unit,
    ): Boolean = runtime.submitNetworkTask(call, rejectedMessage, task)

    internal fun submitSourceNetworkTask(
        call: PluginCall? = null,
        rejectedMessage: String = "Plugin is destroyed",
        task: () -> Unit,
    ): Boolean = runtime.submitSourceNetworkTask(call, rejectedMessage, task)

    internal fun submitNeteaseApiTask(
        call: PluginCall? = null,
        rejectedMessage: String = "NetEase API request cancelled",
        busyMessage: String = "NetEase API executor is saturated",
        task: () -> Unit,
    ): Boolean = runtime.submitNeteaseApiTask(call, rejectedMessage, busyMessage, task)

    private fun resolveNeteaseBridge(): NeteaseBridge? =
        neteaseBridgeOverride ?: (runtime.resolveActivity() as? MainActivity)?.neteaseBridge

    internal fun submitIoTask(
        call: PluginCall? = null,
        rejectedMessage: String = "Plugin is destroyed",
        task: () -> Unit,
    ): Boolean = runtime.submitIoTask(call, rejectedMessage, task)

    internal fun submitHeavyIoTask(
        call: PluginCall? = null,
        rejectedMessage: String = "Plugin is destroyed",
        task: () -> Unit,
    ): Boolean = runtime.submitHeavyIoTask(call, rejectedMessage, task)

    internal fun submitBackgroundTask(
        onRejected: (() -> Unit)? = null,
        task: () -> Unit,
    ): Boolean = runtime.submitBackgroundTask(onRejected, task)

    internal fun submitStagedExportTask(
        onRejected: (() -> Unit)? = null,
        task: () -> Unit,
    ): Boolean = runtime.submitStagedExportTask(onRejected, task)

    internal fun activePendingExportIdsSnapshot(): Set<String> =
        exportCacheCoordinator.activePendingExportIdsSnapshot()

    internal fun tryAcquireExportSlot(exportId: String): Boolean =
        exportCacheCoordinator.tryAcquireExportSlot(exportId)

    internal fun transitionExportPhase(
        exportId: String,
        nextPhase: PluginExportCacheCoordinator.ExportPhase,
    ): Boolean = exportCacheCoordinator.transitionExportPhase(exportId, nextPhase)

    internal fun attachStagedExportServer(sessionId: String, server: AndroidStagedExportServer): Boolean =
        exportCacheCoordinator.attachStagedExportServer(sessionId, server)

    internal fun handleStagedExportServerClosed(sessionId: String, completed: Boolean) =
        exportCacheCoordinator.handleStagedExportServerClosed(sessionId, completed)

    internal fun resetStagedExportForPageReload() =
        exportCacheCoordinator.resetStagedExportForPageReload()

    internal fun releaseExportSlot(exportId: String? = null) =
        exportCacheCoordinator.releaseExportSlot(exportId)

    internal fun stripPayloadAndBindStagedId(
        callData: JSObject,
        stagedExportId: String,
        safeFileName: String,
        mimeType: String,
    ) = exportCacheCoordinator.stripPayloadAndBindStagedId(callData, stagedExportId, safeFileName, mimeType)

    internal fun isMediaBridgeReady(): Boolean = mediaBridgeHandler.isMediaBridgeReady()

    internal fun resetMediaBridgeForPageReload() = mediaBridgeHandler.resetMediaBridgeForPageReload()

    internal fun handleColdStartMediaResume(
        mediaId: String?,
        query: String? = null,
        mediaFocus: String? = null,
        title: String? = null,
        artist: String? = null,
        album: String? = null,
    ) = mediaBridgeHandler.handleColdStartMediaResume(mediaId, query, mediaFocus, title, artist, album)

    internal fun handleColdStartMediaResume(resume: ParsedIncomingIntent.ColdStartMediaResume) =
        mediaBridgeHandler.handleColdStartMediaResume(resume)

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
    ) = mediaBridgeHandler.dispatchMediaAction(
        action = action,
        positionMs = positionMs,
        mediaId = mediaId,
        query = query,
        mediaFocus = mediaFocus,
        title = title,
        artist = artist,
        album = album,
        repeatMode = repeatMode,
        shuffleMode = shuffleMode,
    )

    internal fun markMediaBridgeReadyAndConsumePending(
        activityResumeOverride: ParsedIncomingIntent.ColdStartMediaResume? = null,
    ): JSObject? = mediaBridgeHandler.markMediaBridgeReadyAndConsumePending(activityResumeOverride)

    fun emitBackgroundState(isBackground: Boolean) = systemBridgeHandler.emitBackgroundState(isBackground)

    internal fun dispatchAudioInterruption(event: AudioInterruptionEvent) =
        mediaBridgeHandler.dispatchAudioInterruption(event)

    internal fun buildNetworkStatePayload(snapshot: NetworkSnapshot): JSObject =
        mediaBridgeHandler.buildNetworkStatePayload(snapshot)

    fun emitNetworkState(snapshot: NetworkSnapshot) = mediaBridgeHandler.emitNetworkState(snapshot)

    fun emitSafeAreaInsets(state: SystemBarsState) = systemBridgeHandler.emitSafeAreaInsets(state)

    internal fun buildSystemThemePayload(snapshot: SystemThemeSnapshot): JSObject =
        systemBridgeHandler.buildSystemThemePayload(snapshot)

    internal fun emitSystemThemeChanged(snapshot: SystemThemeSnapshot) =
        systemBridgeHandler.emitSystemThemeChanged(snapshot)

    internal fun buildExternalIntentPayload(intent: ExternalIntentPayload): JSObject =
        systemBridgeHandler.buildExternalIntentPayload(intent)

    internal fun emitExternalIntent(intent: ExternalIntentPayload) =
        systemBridgeHandler.emitExternalIntent(intent)

    internal fun parseMediaQueueItems(rawQueue: JSArray?): List<RecentPlaybackTrack> =
        mediaBridgeHandler.parseMediaQueueItems(rawQueue)

    internal fun buildSystemHealthPayload(snapshot: AndroidSystemHealthSnapshot): JSObject =
        systemBridgeHandler.buildSystemHealthPayload(snapshot)

    internal fun performSaveSourceCookie(
        sourceId: String,
        cookie: String,
        secretStore: AndroidSourceSecretStore? = null,
        oauthManager: SoundCloudOAuthManager? = null,
        onCancelledOAuthCall: ((PluginCall) -> Unit)? = null,
    ): SourceCredentialStatus = if (secretStore != null && onCancelledOAuthCall != null) {
        sourceAuthCoordinator.performSaveSourceCookie(sourceId, cookie, secretStore, oauthManager, onCancelledOAuthCall)
    } else if (secretStore != null) {
        sourceAuthCoordinator.performSaveSourceCookie(sourceId, cookie, secretStore, oauthManager)
    } else if (onCancelledOAuthCall != null) {
        sourceAuthCoordinator.performSaveSourceCookie(
            sourceId = sourceId,
            cookie = cookie,
            oauthManager = oauthManager,
            onCancelledOAuthCall = onCancelledOAuthCall,
        )
    } else {
        sourceAuthCoordinator.performSaveSourceCookie(sourceId = sourceId, cookie = cookie, oauthManager = oauthManager)
    }

    internal fun performClearSourceAuth(
        sourceId: String,
        secretStore: AndroidSourceSecretStore? = null,
        oauthManager: SoundCloudOAuthManager? = null,
        onCancelledOAuthCall: ((PluginCall) -> Unit)? = null,
        clearWebViewCookies: () -> Unit = {},
    ): SourceCredentialStatus = if (secretStore != null && onCancelledOAuthCall != null) {
        sourceAuthCoordinator.performClearSourceAuth(
            sourceId = sourceId,
            secretStore = secretStore,
            oauthManager = oauthManager,
            onCancelledOAuthCall = onCancelledOAuthCall,
            clearWebViewCookies = clearWebViewCookies,
        )
    } else if (secretStore != null) {
        sourceAuthCoordinator.performClearSourceAuth(
            sourceId = sourceId,
            secretStore = secretStore,
            oauthManager = oauthManager,
            clearWebViewCookies = clearWebViewCookies,
        )
    } else if (onCancelledOAuthCall != null) {
        sourceAuthCoordinator.performClearSourceAuth(
            sourceId = sourceId,
            oauthManager = oauthManager,
            onCancelledOAuthCall = onCancelledOAuthCall,
            clearWebViewCookies = clearWebViewCookies,
        )
    } else {
        sourceAuthCoordinator.performClearSourceAuth(
            sourceId = sourceId,
            oauthManager = oauthManager,
            clearWebViewCookies = clearWebViewCookies,
        )
    }

    internal fun prepareEmbeddedWebLogin(
        sourceId: String,
        oauthManager: SoundCloudOAuthManager? = null,
        onCancelledOAuthCall: ((PluginCall) -> Unit)? = null,
    ): Boolean = if (onCancelledOAuthCall != null) {
        sourceAuthCoordinator.prepareEmbeddedWebLogin(sourceId, oauthManager, onCancelledOAuthCall)
    } else {
        sourceAuthCoordinator.prepareEmbeddedWebLogin(sourceId, oauthManager)
    }

    internal fun setPendingSoundCloudOAuthCallForTest(
        call: PluginCall?,
        launchedAtMs: Long = runtime.currentTimeMs(),
    ) = sourceAuthCoordinator.setPendingSoundCloudOAuthCallForTest(call, launchedAtMs)

    internal fun currentSoundCloudOAuthPhaseForTest(): SoundCloudOAuthPhase =
        sourceAuthCoordinator.currentSoundCloudOAuthPhaseForTest()

    internal fun hasPendingSoundCloudOAuthCall(): Boolean =
        sourceAuthCoordinator.hasPendingSoundCloudOAuthCall()

    fun onHostResumed() = sourceAuthCoordinator.onHostResumed()

    fun handleIncomingSoundCloudOAuthCallback(rawCallbackUrl: String) =
        sourceAuthCoordinator.handleIncomingSoundCloudOAuthCallback(rawCallbackUrl)

    fun handleIncomingVerificationLink(link: DetectedVerificationLink) =
        sourceAuthCoordinator.handleIncomingVerificationLink(link)

    internal fun emitLocalScanProgress(active: Boolean, folderName: String, completedSongs: Int, totalSongs: Int) =
        safLibraryHandler.emitLocalScanProgress(active, folderName, completedSongs, totalSongs)

    // -------------------------------------------------------------------------
    // @PluginMethod (55) & @ActivityCallback (2) entry points
    // -------------------------------------------------------------------------

    // --- Media domain (7) ---
    @PluginMethod
    fun notifyMediaBridgeReady(call: PluginCall) = mediaBridgeHandler.notifyMediaBridgeReady(call)

    @PluginMethod
    fun getAudioInterruptionState(call: PluginCall) = mediaBridgeHandler.getAudioInterruptionState(call)

    @PluginMethod
    fun getNetworkState(call: PluginCall) = mediaBridgeHandler.getNetworkState(call)

    @PluginMethod
    fun updateMediaState(call: PluginCall) = mediaBridgeHandler.updateMediaState(call)

    @PluginMethod
    fun clearMediaState(call: PluginCall) = mediaBridgeHandler.clearMediaState(call)

    @PluginMethod
    fun setSleepTimer(call: PluginCall) = mediaBridgeHandler.setSleepTimer(call)

    @PluginMethod
    fun cancelSleepTimer(call: PluginCall) = mediaBridgeHandler.cancelSleepTimer(call)

    // --- System domain (19) ---
    @PluginMethod
    fun moveTaskToBack(call: PluginCall) = systemBridgeHandler.moveTaskToBack(call)

    @PluginMethod
    fun setBackInterceptionEnabled(call: PluginCall) = systemBridgeHandler.setBackInterceptionEnabled(call)

    @PluginMethod
    fun setGestureExclusionRects(call: PluginCall) = systemBridgeHandler.setGestureExclusionRects(call)

    @PluginMethod
    fun getSafeAreaInsets(call: PluginCall) = systemBridgeHandler.getSafeAreaInsets(call)

    @PluginMethod
    fun setImmersiveMode(call: PluginCall) = systemBridgeHandler.setImmersiveMode(call)

    @PluginMethod
    fun getImmersiveMode(call: PluginCall) = systemBridgeHandler.getImmersiveMode(call)

    @PluginMethod
    fun setKeepScreenOn(call: PluginCall) = systemBridgeHandler.setKeepScreenOn(call)

    @PluginMethod
    fun setSystemBarAppearance(call: PluginCall) = systemBridgeHandler.setSystemBarAppearance(call)

    @PluginMethod
    fun getSystemTheme(call: PluginCall) = systemBridgeHandler.getSystemTheme(call)

    @PluginMethod
    fun getLaunchContext(call: PluginCall) = systemBridgeHandler.getLaunchContext(call)

    @PluginMethod
    fun setNativeTheme(call: PluginCall) = systemBridgeHandler.setNativeTheme(call)

    @PluginMethod
    fun consumePendingExternalIntent(call: PluginCall) = systemBridgeHandler.consumePendingExternalIntent(call)

    @PluginMethod
    fun getAppInfo(call: PluginCall) = systemBridgeHandler.getAppInfo(call)

    @PluginMethod
    fun openExternalUrl(call: PluginCall) = systemBridgeHandler.openExternalUrl(call)

    @PluginMethod
    fun getSystemHealthStatus(call: PluginCall) = systemBridgeHandler.getSystemHealthStatus(call)

    @PluginMethod
    fun openAppSettings(call: PluginCall) = systemBridgeHandler.openAppSettings(call)

    @PluginMethod
    fun shareText(call: PluginCall) = systemBridgeHandler.shareText(call)

    @PluginMethod
    fun readClipboardText(call: PluginCall) = systemBridgeHandler.readClipboardText(call)

    @PluginMethod
    fun writeClipboardText(call: PluginCall) = systemBridgeHandler.writeClipboardText(call)

    // --- AI domain (4) ---
    @PluginMethod
    fun getAiCredentialStatus(call: PluginCall) = aiBridgeHandler.getAiCredentialStatus(call)

    @PluginMethod
    fun saveAiApiKey(call: PluginCall) = aiBridgeHandler.saveAiApiKey(call)

    @PluginMethod
    fun clearAiApiKey(call: PluginCall) = aiBridgeHandler.clearAiApiKey(call)

    @PluginMethod
    fun aiHttpRequest(call: PluginCall) = aiBridgeHandler.aiHttpRequest(call)

    // --- Export & Cache domain (7 + 1 @ActivityCallback) ---
    @PluginMethod
    fun beginStagedExport(call: PluginCall) = exportCacheCoordinator.beginStagedExport(call)

    @PluginMethod
    fun commitStagedExport(call: PluginCall) = exportCacheCoordinator.commitStagedExport(call)

    @PluginMethod
    fun abortStagedExport(call: PluginCall) = exportCacheCoordinator.abortStagedExport(call)

    @PluginMethod
    fun exportFile(call: PluginCall) = exportCacheCoordinator.exportFile(call)

    @ActivityCallback
    private fun handleExportFileResult(call: PluginCall?, result: ActivityResult) =
        exportCacheCoordinator.handleExportFileResult(call, result)

    @PluginMethod
    fun getStorageInfo(call: PluginCall) = exportCacheCoordinator.getStorageInfo(call)

    @PluginMethod
    fun clearNativeCache(call: PluginCall) = exportCacheCoordinator.clearNativeCache(call)

    @PluginMethod
    fun trimWebViewMemory(call: PluginCall) = exportCacheCoordinator.trimWebViewMemory(call)

    // --- Source & Auth domain (8) ---
    @PluginMethod
    fun sourceHttpRequest(call: PluginCall) = sourceAuthCoordinator.sourceHttpRequest(call)

    @PluginMethod
    fun neteaseApiRequest(call: PluginCall) {
        val routePath = call.getString("route")?.trim().orEmpty()
        if (routePath.isEmpty()) {
            runtime.safeReject(call, "Missing NetEase API route", operation = "neteaseApiRequest")
            return
        }
        val rawQuery = call.getString("query")?.trimStart('?')?.ifEmpty { null }
        val timeoutMs = call.getInt("timeoutMs")?.toLong()?.takeIf { it > 0L }
        val bridgeInstance = resolveNeteaseBridge()
        if (bridgeInstance == null) {
            runtime.safeReject(call, "NetEase bridge is unavailable", operation = "neteaseApiRequest")
            return
        }
        val enqueuedAtMs = runtime.currentTimeMs()
        runtime.submitNeteaseApiTask(
            call = call,
            rejectedMessage = "NetEase API request cancelled",
            busyMessage = "NetEase API executor is saturated",
        ) {
            if (runtime.isDestroyed.get()) return@submitNeteaseApiTask
            if (timeoutMs != null && runtime.currentTimeMs() - enqueuedAtMs >= timeoutMs) {
                val timeoutPayload = JSObject().apply {
                    put("statusCode", 504)
                    put("bodyJson", """{"code":504,"msg":"Request timeout"}""")
                }
                runtime.safeResolve(call, timeoutPayload, "neteaseApiRequest")
                return@submitNeteaseApiTask
            }
            val result = bridgeInstance.handleRequest(
                routePath = routePath,
                rawQuery = rawQuery,
                extraCookieHeader = null,
            )
            if (runtime.isDestroyed.get()) return@submitNeteaseApiTask
            val payload = JSObject().apply {
                put("statusCode", result.statusCode)
                put("bodyJson", result.bodyJson)
            }
            runtime.safeResolve(call, payload, "neteaseApiRequest")
        }
    }

    @PluginMethod
    fun getSourceAuthStatus(call: PluginCall) = sourceAuthCoordinator.getSourceAuthStatus(call)

    @PluginMethod
    fun saveSourceCookie(call: PluginCall) = sourceAuthCoordinator.saveSourceCookie(call)

    @PluginMethod
    fun clearSourceAuth(call: PluginCall) = sourceAuthCoordinator.clearSourceAuth(call)

    @PluginMethod
    fun openSourceWebLogin(call: PluginCall) = sourceAuthCoordinator.openSourceWebLogin(call)

    @PluginMethod
    fun getSourceExternalApps(call: PluginCall) = sourceAuthCoordinator.getSourceExternalApps(call)

    @PluginMethod
    fun openOfficialSourceApp(call: PluginCall) = sourceAuthCoordinator.openOfficialSourceApp(call)

    // --- SAF Local Library domain (5 + 1 @ActivityCallback) ---
    @PluginMethod
    fun pickLocalDirectory(call: PluginCall) = safLibraryHandler.pickLocalDirectory(call)

    @ActivityCallback
    private fun handlePickLocalDirectoryResult(call: PluginCall?, result: ActivityResult) =
        safLibraryHandler.handlePickLocalDirectoryResult(call, result)

    @PluginMethod
    fun listLocalDirectories(call: PluginCall) = safLibraryHandler.listLocalDirectories(call)

    @PluginMethod
    fun checkLocalDirectoryPermission(call: PluginCall) = safLibraryHandler.checkLocalDirectoryPermission(call)

    @PluginMethod
    fun releaseLocalDirectory(call: PluginCall) = safLibraryHandler.releaseLocalDirectory(call)

    @PluginMethod
    fun scanLocalDirectory(call: PluginCall) = safLibraryHandler.scanLocalDirectory(call)

    // --- Local Cover Asset Store domain (5) ---
    @PluginMethod
    fun hasLocalCoverAsset(call: PluginCall) = localCoverHandler.hasLocalCoverAsset(call)

    @PluginMethod
    fun saveLocalCoverAsset(call: PluginCall) = localCoverHandler.saveLocalCoverAsset(call)

    @PluginMethod
    fun removeLocalCoverAsset(call: PluginCall) = localCoverHandler.removeLocalCoverAsset(call)

    @PluginMethod
    fun removeLocalCoverAssets(call: PluginCall) = localCoverHandler.removeLocalCoverAssets(call)

    @PluginMethod
    fun clearLocalCoverAssets(call: PluginCall) = localCoverHandler.clearLocalCoverAssets(call)
}
