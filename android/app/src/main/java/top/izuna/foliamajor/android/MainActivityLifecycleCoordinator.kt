package top.izuna.foliamajor.android

// MainActivity 的纯 Kotlin 生命周期与交互协作者：冷启动待交接缓存、Edge-to-Edge 安全区转发、返回键决策及清理分发。
import android.os.Build
import org.json.JSONObject
import top.izuna.foliamajor.android.source.DetectedVerificationLink
import top.izuna.foliamajor.android.source.SoundCloudOAuthManager
import top.izuna.foliamajor.android.source.SourceWebLoginPolicy

/** 原生 Activity 启动上下文只读快照，用于向前端区分冷启动与 savedInstanceState 重建恢复。 */
internal data class AndroidLaunchContextSnapshot(
    val restoredFromSavedState: Boolean,
    val immersiveRequested: Boolean = false,
    val lightSystemBarsRequested: Boolean = false,
) {
    fun toJsonObject(): JSONObject = JSONObject().apply {
        put("restoredFromSavedState", restoredFromSavedState)
        put("immersiveRequested", immersiveRequested)
        put("lightSystemBarsRequested", lightSystemBarsRequested)
    }
}

/** 构造注入到 WebView 的只读启动上下文脚本。 */
internal object AndroidLaunchContextPolicy {
    const val WEB_STATE_GLOBAL = "__foliaAndroidLaunchContext"

    fun buildWebSyncScript(snapshot: AndroidLaunchContextSnapshot): String {
        val detail = snapshot.toJsonObject().toString()
        return "(function(){" +
            "var d=Object.freeze($detail);" +
            "try{Object.defineProperty(window,'$WEB_STATE_GLOBAL',{value:d,configurable:true,writable:false,enumerable:true});}" +
            "catch(_){window.$WEB_STATE_GLOBAL=d;}" +
            "})();"
    }
}

/** 像素单位的四边安全区边距值对象，避免纯 Kotlin 计算依赖 Android Insets 类。 */
internal data class EdgeInsetsPx(
    val left: Int,
    val top: Int,
    val right: Int,
    val bottom: Int,
)

/** Edge-to-Edge WindowInsets 分发计算结果。 */
internal data class EdgeToEdgeDispatchPlan(
    val decorBottomPaddingPx: Int,
    val forwardedInsets: EdgeInsetsPx,
    val systemBarsState: SystemBarsState,
    val forwardedImeInsets: EdgeInsetsPx = EdgeInsetsPx(0, 0, 0, 0),
)

/** 返回键交由 WebView 处理后的宿主行为决策。 */
internal enum class MainActivityBackDecision {
    HANDLED_BY_WEB,
    MOVE_TASK_TO_BACK,
}

/**
 * 统一管理 `MainActivity` 的冷启动待交接数据（OAuth 回调、验证链接、分享内容）的入队、去重与延迟消费。
 *
 * 关键保证：
 * - 过滤 `FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY`，防止从最近任务恢复时重复触发历史 Intent；
 * - 依托 [MainActivityIntentState] 对重复 OAuth 回调与分享链接去重；
 * - 当 `FoliaAndroidPlugin.activeInstance` 尚未就绪时安全暂存并在 `onResume` 中保留，避免过早消费导致冷启动回调丢失。
 */
internal class MainActivityPendingHandoffCoordinator(
    private val intentState: MainActivityIntentState,
    private val oauthCallbackMatcher: (rawUrl: String, expectedRedirectUri: String) -> Boolean = { rawUrl, expected ->
        SoundCloudOAuthManager.isCallbackUrl(rawUrl, expected)
    },
    private val verificationLinkExtractor: (String?) -> DetectedVerificationLink? = {
        SourceWebLoginPolicy.extractVerificationLink(it)
    },
) {
    companion object {
        const val ACTION_VIEW = "android.intent.action.VIEW"
        const val FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY = IncomingShareIntentResolver.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY
    }

    private var pendingOAuthCallbackUrl: String? = null
    private var pendingVerificationLink: DetectedVerificationLink? = null
    private var pendingSharedContent: SharedContentPayload? = null
    private var pendingExternalIntent: ExternalIntentPayload? = null
    private var pendingColdStartMediaResume: ParsedIncomingIntent.ColdStartMediaResume? = null

    fun hasPendingOAuthCallback(): Boolean = pendingOAuthCallbackUrl != null

    fun hasPendingVerificationLink(): Boolean = pendingVerificationLink != null

    fun hasPendingSharedContent(): Boolean = pendingSharedContent != null

    fun hasPendingExternalIntent(): Boolean = pendingExternalIntent != null

    fun hasPendingColdStartMediaResume(): Boolean = pendingColdStartMediaResume != null

    fun isLaunchedFromHistory(flags: Int): Boolean = (flags and FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0

    /** 处理外部浏览器回跳的 SoundCloud OAuth 重定向 Intent。 */
    fun handleIncomingOAuthRedirect(
        action: String?,
        dataUrl: String?,
        flags: Int,
        expectedRedirectUri: String,
        isPluginReady: Boolean,
        onClearConsumedIntent: () -> Unit,
        onDeliverImmediately: (String) -> Unit,
    ) {
        if (action != ACTION_VIEW || isLaunchedFromHistory(flags)) return
        val rawUrl = dataUrl?.trim().orEmpty()
        if (rawUrl.isEmpty()) return
        if (!oauthCallbackMatcher(rawUrl, expectedRedirectUri)) return
        if (!intentState.markConsumedIfNew(MainActivityIntentState.KIND_OAUTH_REDIRECT, rawUrl)) {
            onClearConsumedIntent()
            return
        }
        onClearConsumedIntent()
        if (isPluginReady) {
            onDeliverImmediately(rawUrl)
        } else {
            pendingOAuthCallbackUrl = rawUrl
        }
    }

    /** 处理系统 `ACTION_SEND` 分享 Intent（验证链接或普通分享内容）。 */
    fun handleIncomingShareIntent(
        input: IncomingShareInput?,
        isPluginReady: Boolean,
        isWebViewLoaded: Boolean,
        nextSeq: () -> Long,
        onClearConsumedIntent: () -> Unit,
        onDeliverVerificationImmediately: (DetectedVerificationLink) -> Unit,
        onFlushSharedContent: (SharedContentPayload) -> Unit,
    ) {
        if (input == null) return
        when (
            val outcome = IncomingShareIntentResolver.dispatch(
                input = input,
                intentState = intentState,
                verificationLinkExtractor = verificationLinkExtractor,
                nextSeq = nextSeq,
            )
        ) {
            IncomingShareDispatchOutcome.Ignored -> return
            IncomingShareDispatchOutcome.Duplicate -> {
                onClearConsumedIntent()
                return
            }
            is IncomingShareDispatchOutcome.DeliverVerificationLink -> {
                onClearConsumedIntent()
                if (isPluginReady) {
                    onDeliverVerificationImmediately(outcome.detected)
                } else {
                    pendingVerificationLink = outcome.detected
                }
            }
            is IncomingShareDispatchOutcome.DeliverSharedContent -> {
                onClearConsumedIntent()
                pendingSharedContent = outcome.payload
                if (isWebViewLoaded) {
                    consumePendingSharedContent()?.let(onFlushSharedContent)
                }
            }
        }
    }

    /** 供插件初始化完成或恢复就绪后精确消费一次待交接的 OAuth 回调 URL。 */
    fun consumePendingOAuthCallbackUrl(): String? {
        val url = pendingOAuthCallbackUrl
        pendingOAuthCallbackUrl = null
        return url
    }

    /** 供插件初始化完成或恢复就绪后精确消费一次待交接的验证链接。 */
    fun consumePendingVerificationLink(): DetectedVerificationLink? {
        val link = pendingVerificationLink
        pendingVerificationLink = null
        return link
    }

    /** 供 WebView 页面加载完成后精确消费一次待交接的普通分享内容。 */
    fun consumePendingSharedContent(): SharedContentPayload? {
        val payload = pendingSharedContent
        pendingSharedContent = null
        return payload
    }

    /** 供前端初始化或恢复就绪后精确消费一次待交接的统一外部 Intent（分享、Deep Link、音频打开等）。 */
    fun consumePendingExternalIntent(): ExternalIntentPayload? {
        val payload = pendingExternalIntent
        pendingExternalIntent = null
        return payload
    }

    /** 供前端媒体桥接就绪后精确消费一次冷启动恢复指令（包含可选目标 mediaId 或语音搜索载荷）。 */
    fun consumePendingColdStartMediaResumeRequest(): ParsedIncomingIntent.ColdStartMediaResume? {
        val pending = pendingColdStartMediaResume
        pendingColdStartMediaResume = null
        return pending
    }

    /** 供前端媒体桥接就绪后精确消费一次冷启动恢复指令（兼容旧版仅读取 mediaId 的调用方）。 */
    fun consumePendingColdStartMediaResume(): Pair<Boolean, String?> {
        val pending = consumePendingColdStartMediaResumeRequest() ?: return false to null
        return true to pending.mediaId
    }

    /**
     * 统一入口：解析并分发所有外部 Intent（OAuth 回调、验证链接、Deep Link、本地音频与通用分享）。
     * 无论消费、去重还是不支持的载荷均清理已消费 Intent，确保不会因配置变更或历史栈重放。
     */
    fun handleIncomingIntent(
        input: IncomingIntentInput?,
        isPluginReady: Boolean,
        isWebViewLoaded: Boolean,
        nextSeq: () -> Long,
        onClearConsumedIntent: () -> Unit,
        onDeliverOAuthImmediately: (String) -> Unit,
        onDeliverVerificationImmediately: (DetectedVerificationLink) -> Unit,
        onAuthorizeExternalAudioUri: (String) -> Boolean = { true },
        onDeliverExternalIntentImmediately: (ExternalIntentPayload) -> Unit,
        onDeliverColdStartMediaResumeImmediately: ((String?) -> Unit)? = null,
        onDeliverColdStartMediaResumeRequestImmediately: ((ParsedIncomingIntent.ColdStartMediaResume) -> Unit)? = null,
        isRestoredFromSavedState: Boolean = false,
    ) {
        if (input == null) return
        val parsed = IncomingIntentParser.parse(
            input = input,
            oauthCallbackMatcher = oauthCallbackMatcher,
            verificationLinkExtractor = verificationLinkExtractor,
            nextSeq = nextSeq,
        )
        if (parsed is ParsedIncomingIntent.Ignored) return
        if (isRestoredFromSavedState) {
            onClearConsumedIntent()
            return
        }
        when (parsed) {
            ParsedIncomingIntent.Ignored -> return

            is ParsedIncomingIntent.OAuthCallback -> {
                if (!intentState.markConsumedIfNew(MainActivityIntentState.KIND_OAUTH_REDIRECT, parsed.rawUrl)) {
                    onClearConsumedIntent()
                    return
                }
                onClearConsumedIntent()
                if (isPluginReady) {
                    onDeliverOAuthImmediately(parsed.rawUrl)
                } else {
                    pendingOAuthCallbackUrl = parsed.rawUrl
                }
            }

            is ParsedIncomingIntent.VerificationLink -> {
                if (!intentState.markConsumedIfNew(MainActivityIntentState.KIND_SHARE_VERIFICATION, parsed.detected.url)) {
                    onClearConsumedIntent()
                    return
                }
                onClearConsumedIntent()
                if (isPluginReady) {
                    onDeliverVerificationImmediately(parsed.detected)
                } else {
                    pendingVerificationLink = parsed.detected
                }
            }

            is ParsedIncomingIntent.ColdStartMediaResume -> {
                onClearConsumedIntent()
                if (isPluginReady && onDeliverColdStartMediaResumeRequestImmediately != null) {
                    onDeliverColdStartMediaResumeRequestImmediately(parsed)
                } else if (isPluginReady && onDeliverColdStartMediaResumeImmediately != null) {
                    onDeliverColdStartMediaResumeImmediately(parsed.mediaId)
                } else {
                    pendingColdStartMediaResume = parsed
                }
            }

            is ParsedIncomingIntent.ExternalIntent -> {
                if (
                    MainActivityIntentState.requiresPermanentDedupe(parsed.dedupeKind) &&
                    !intentState.markConsumedIfNew(parsed.dedupeKind, parsed.dedupeKey)
                ) {
                    onClearConsumedIntent()
                    return
                }
                onClearConsumedIntent()
                var payload = parsed.payload
                if (payload.kind == IncomingIntentParser.KIND_AUDIO) {
                    val items = payload.audioItems.orEmpty()
                    val urisToCheck = if (items.isNotEmpty()) {
                        items.map { it.audioUri }
                    } else {
                        listOfNotNull(payload.audioUri)
                    }
                    if (urisToCheck.isEmpty() || urisToCheck.any { !onAuthorizeExternalAudioUri(it) }) {
                        payload = payload.copy(
                            kind = IncomingIntentParser.KIND_UNSUPPORTED,
                            audioItems = null,
                            reason = "audio_authorization_failed",
                        )
                    }
                }
                deliverOrStageExternalIntent(
                    payload = payload,
                    isPluginReady = isPluginReady,
                    isWebViewLoaded = isWebViewLoaded,
                    onDeliverExternalIntentImmediately = onDeliverExternalIntentImmediately,
                )
            }
        }
    }

    /** Delivers an already-prepared external intent immediately if WebView & plugin are ready, otherwise stages it for cold-start handoff. */
    fun deliverOrStageExternalIntent(
        payload: ExternalIntentPayload,
        isPluginReady: Boolean,
        isWebViewLoaded: Boolean,
        onDeliverExternalIntentImmediately: (ExternalIntentPayload) -> Unit,
    ) {
        if (isPluginReady && isWebViewLoaded) {
            onDeliverExternalIntentImmediately(payload)
        } else {
            pendingExternalIntent = payload
        }
    }

    /**
     * 在 `MainActivity.onResume` 期间按插件就绪状态分发待交接事件：
     * - 仅当 [pluginAvailable] 为 `true` 时消费并交付待交接的 OAuth 回调与验证链接；
     * - 若插件尚未就绪，保留暂存内容等待 `FoliaAndroidPlugin.load()` 主动拉取，不提前清空。
     */
    fun dispatchOnResume(
        pluginAvailable: Boolean,
        onDeliverOAuth: (String) -> Unit,
        onHostResumed: () -> Unit,
        onDeliverVerification: (DetectedVerificationLink) -> Unit,
        webViewPageLoaded: Boolean,
        onFlushSharedContent: (SharedContentPayload) -> Unit,
    ) {
        if (pluginAvailable) {
            val pendingOAuth = consumePendingOAuthCallbackUrl()
            if (pendingOAuth != null) {
                onDeliverOAuth(pendingOAuth)
            } else {
                onHostResumed()
            }
            val pendingVerification = consumePendingVerificationLink()
            if (pendingVerification != null) {
                onDeliverVerification(pendingVerification)
            }
        }
        if (webViewPageLoaded) {
            consumePendingSharedContent()?.let(onFlushSharedContent)
        }
    }

    fun flushPendingExternalIntentIfReady(
        isPluginReady: Boolean,
        isWebViewLoaded: Boolean,
        onDeliver: (ExternalIntentPayload) -> Unit,
    ) {
        if (isPluginReady && isWebViewLoaded) {
            consumePendingExternalIntent()?.let(onDeliver)
        }
    }
}

/** 计算 `MainActivity` Edge-to-Edge 模式下 decorView 底部 padding、转发给 WebView 的安全区与状态快照。 */
internal object MainActivityEdgeToEdgePolicy {
    fun compute(
        immersive: Boolean,
        imeVisible: Boolean,
        imeBottomPx: Int,
        systemBarsAndCutout: EdgeInsetsPx,
        displayCutout: EdgeInsetsPx,
        density: Float,
        statusBarVisible: Boolean,
        navigationBarVisible: Boolean,
        isInMultiWindowMode: Boolean = false,
        imeInsets: EdgeInsetsPx = EdgeInsetsPx(0, 0, 0, imeBottomPx.coerceAtLeast(0)),
    ): EdgeToEdgeDispatchPlan {
        val effectiveImmersive = SystemBarsState.resolveEffectiveImmersive(
            immersiveRequested = immersive,
            isInMultiWindowMode = isInMultiWindowMode,
        )
        val insetSource = SystemBarsState.resolveSafeAreaInsetSource(
            immersiveRequested = immersive,
            isInMultiWindowMode = isInMultiWindowMode,
        )
        val decorBottomPaddingPx = if (imeVisible) imeBottomPx.coerceAtLeast(0) else 0
        val activeInsets = when (insetSource) {
            SafeAreaInsetSource.DISPLAY_CUTOUT_ONLY -> displayCutout
            SafeAreaInsetSource.SYSTEM_BARS_AND_CUTOUT -> systemBarsAndCutout
        }
        val effectiveBottomPx = SystemBarsState.resolveEffectiveBottomSafeInsetPx(
            bottomPx = activeInsets.bottom,
            imeVisible = imeVisible,
            imeBottomPx = decorBottomPaddingPx,
        )
        val forwardedInsets = if (activeInsets.bottom != effectiveBottomPx) {
            activeInsets.copy(bottom = effectiveBottomPx)
        } else {
            activeInsets
        }
        val forwardedImeInsets = if (imeVisible && decorBottomPaddingPx > 0) {
            EdgeInsetsPx(left = 0, top = 0, right = 0, bottom = 0)
        } else {
            EdgeInsetsPx(
                left = imeInsets.left.coerceAtLeast(0),
                top = imeInsets.top.coerceAtLeast(0),
                right = imeInsets.right.coerceAtLeast(0),
                bottom = imeInsets.bottom.coerceAtLeast(0),
            )
        }
        val state = SystemBarsState.fromPixels(
            topPx = activeInsets.top,
            rightPx = activeInsets.right,
            bottomPx = activeInsets.bottom,
            leftPx = activeInsets.left,
            density = density,
            immersive = effectiveImmersive,
            statusBarVisible = statusBarVisible,
            navigationBarVisible = navigationBarVisible,
            imeVisible = imeVisible,
            isInMultiWindowMode = isInMultiWindowMode,
            imeBottomPx = decorBottomPaddingPx,
        )
        return EdgeToEdgeDispatchPlan(
            decorBottomPaddingPx = decorBottomPaddingPx,
            forwardedInsets = forwardedInsets,
            systemBarsState = state,
            forwardedImeInsets = forwardedImeInsets,
        )
    }
}

/** 封装 `MainActivity` 返回键 JS 桥接脚本与结果判定。 */
internal object MainActivityBackPolicy {
    val BACK_DISPATCH_SCRIPT: String = """
        (function(){
            var ev = new CustomEvent('folia-android-back', { cancelable: true });
            window.dispatchEvent(ev);
            return ev.defaultPrevented ? 'handled' : 'unhandled';
        })();
    """.trimIndent()

    fun resolveBackDecision(hasWebView: Boolean, jsResult: String?): MainActivityBackDecision {
        if (!hasWebView) return MainActivityBackDecision.MOVE_TASK_TO_BACK
        val handled = jsResult != null && jsResult.contains("handled") && !jsResult.contains("unhandled")
        return if (handled) {
            MainActivityBackDecision.HANDLED_BY_WEB
        } else {
            MainActivityBackDecision.MOVE_TASK_TO_BACK
        }
    }
}

/** 封装 `MainActivity` 内存回收阈值分级与销毁阶段资源清理顺序。 */
internal object MainActivityLifecycleCleanup {
    /** 等价于 `ComponentCallbacks2.TRIM_MEMORY_RUNNING_LOW`。 */
    const val TRIM_MEMORY_RUNNING_LOW = 10

    /** 等价于 `ComponentCallbacks2.TRIM_MEMORY_RUNNING_CRITICAL`。 */
    const val TRIM_MEMORY_RUNNING_CRITICAL = 15

    /** 等价于 `ComponentCallbacks2.TRIM_MEMORY_UI_HIDDEN`。 */
    const val TRIM_MEMORY_UI_HIDDEN = 20

    /** 等价于 `ComponentCallbacks2.TRIM_MEMORY_BACKGROUND`。 */
    const val TRIM_MEMORY_BACKGROUND = 40

    /** 等价于 `ComponentCallbacks2.TRIM_MEMORY_MODERATE`。 */
    const val TRIM_MEMORY_MODERATE = 60

    /** 等价于 `ComponentCallbacks2.TRIM_MEMORY_COMPLETE`。 */
    const val TRIM_MEMORY_COMPLETE = 80

    fun shouldEvictIdleConnections(
        level: Int,
        isPlaybackActive: Boolean = false,
    ): Boolean {
        if (level == TRIM_MEMORY_UI_HIDDEN) return false
        if (level == TRIM_MEMORY_RUNNING_CRITICAL || level >= TRIM_MEMORY_MODERATE) {
            return true
        }
        if (isPlaybackActive) return false
        return level >= TRIM_MEMORY_RUNNING_LOW
    }

    fun handleTrimMemory(
        level: Int,
        isPlaybackActive: Boolean = false,
        executeAsync: (Runnable) -> Unit,
        evictIdleConnections: () -> Unit,
    ): Boolean {
        if (!shouldEvictIdleConnections(level, isPlaybackActive = isPlaybackActive)) return false
        executeAsync(Runnable { evictIdleConnections() })
        return true
    }

    fun handleDestroy(
        cancelScopedRequests: () -> Unit,
        closeNeteaseBridge: () -> Unit,
        dismissLoginDialog: () -> Unit,
    ) {
        cancelScopedRequests()
        closeNeteaseBridge()
        dismissLoginDialog()
    }
}

/** 编排 `MainActivity` 配置变更与多窗口切换时的手势排除清理、沉浸式、insets 与折叠姿态重同步顺序。 */
internal object MainActivityWindowResyncCoordinator {
    fun resyncOnWindowOrConfigChange(
        uiMode: Int,
        initialMultiWindow: Boolean,
        latestMultiWindowProvider: () -> Boolean,
        clearGestureExclusionRects: () -> Unit,
        handleUiModeConfigurationChange: (Int) -> Unit,
        notifyActiveLoginDialog: () -> Unit = {},
        applyImmersiveForMultiWindow: (Boolean) -> Unit,
        applyNativeSurfaceBackground: () -> Unit,
        requestApplyInsets: () -> Unit,
        postToNextFrame: (Runnable) -> Unit,
        dispatchGestureExclusionResyncToWebView: () -> Unit,
        reprojectFoldablePosture: () -> Unit = {},
    ) {
        clearGestureExclusionRects()
        handleUiModeConfigurationChange(uiMode)
        notifyActiveLoginDialog()
        val reapply: (Boolean) -> Unit = { multiWindow ->
            applyImmersiveForMultiWindow(multiWindow)
            applyNativeSurfaceBackground()
            requestApplyInsets()
        }
        reapply(initialMultiWindow)
        postToNextFrame(
            Runnable {
                reapply(latestMultiWindowProvider())
                reprojectFoldablePosture()
                dispatchGestureExclusionResyncToWebView()
            },
        )
    }
}

/** 封装 `MainActivity` 恢复态与省流广播下网络计量属性及流量节省模式的差分刷新决策。 */
internal object MainActivityNetworkPolicyCoordinator {
    const val REASON_RESUME_POLICY = "resume-policy"
    const val REASON_DATA_SAVER_BROADCAST = "data-saver-broadcast"

    fun shouldRegisterDataSaverReceiver(
        sdkIntProvider: SdkIntProvider = DEFAULT_SDK_INT_PROVIDER,
    ): Boolean = isAtLeastSdk(Build.VERSION_CODES.N, sdkIntProvider)

    fun refreshPolicy(
        tracker: NetworkTransitionTracker,
        dataSaver: Boolean,
        resolveConnectedMetered: () -> Boolean,
        reason: String = REASON_RESUME_POLICY,
    ): NetworkTransitionDecision? {
        val current = tracker.current()
        val metered = if (current.connected) {
            resolveConnectedMetered()
        } else {
            false
        }
        if (current.dataSaver == dataSaver && current.metered == metered) {
            return null
        }
        return tracker.onNetworkState(
            connected = current.connected,
            validated = current.validated,
            transport = current.transport,
            networkHandle = current.networkHandle,
            reason = reason,
            metered = metered,
            dataSaver = dataSaver,
        )
    }

    fun refreshPolicyOnResume(
        tracker: NetworkTransitionTracker,
        dataSaver: Boolean,
        resolveConnectedMetered: () -> Boolean,
    ): NetworkTransitionDecision? = refreshPolicy(
        tracker = tracker,
        dataSaver = dataSaver,
        resolveConnectedMetered = resolveConnectedMetered,
        reason = REASON_RESUME_POLICY,
    )

    fun handleDataSaverBroadcast(
        action: String?,
        expectedAction: String,
        tracker: NetworkTransitionTracker,
        dataSaver: Boolean,
        resolveConnectedMetered: () -> Boolean,
    ): NetworkTransitionDecision? {
        if (action != expectedAction) {
            return null
        }
        return refreshPolicy(
            tracker = tracker,
            dataSaver = dataSaver,
            resolveConnectedMetered = resolveConnectedMetered,
            reason = REASON_DATA_SAVER_BROADCAST,
        )
    }
}

/**
 * 封装 `MainActivity` 切后台渲染降载与前台通知补晋升的生命周期协作决策：
 * - 非多窗口模式下在 `onPause` 提前通知前端降载并请求非阻塞前台服务检查；
 * - 多窗口分屏模式下 `onPause` 不冻结仍可见的窗口，由 `onStop` 兜底降载；
 * - `onStart` 与 `onResume` 均发出前台恢复信号（由前端 `lastBackgroundRef` 幂等去重），
 *   避免取消手势或关闭系统弹窗仅触发 `onPause -> onResume` 时动画停留在冻结态。
 */
internal object MainActivityBackgroundTransitionCoordinator {
    fun onStart(emitBackgroundState: (Boolean) -> Unit) {
        emitBackgroundState(false)
    }

    fun onResume(emitBackgroundState: (Boolean) -> Unit) {
        emitBackgroundState(false)
    }

    fun onPause(
        isInMultiWindowMode: Boolean,
        ensureForegroundForBackground: () -> Unit,
        emitBackgroundState: (Boolean) -> Unit,
    ) {
        if (isInMultiWindowMode) {
            return
        }
        emitBackgroundState(true)
        ensureForegroundForBackground()
    }

    fun onStop(
        ensureForegroundForBackground: () -> Unit,
        emitBackgroundState: (Boolean) -> Unit,
    ) {
        ensureForegroundForBackground()
        emitBackgroundState(true)
    }
}
