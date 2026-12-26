package top.izuna.foliamajor.android

// MainActivity 的纯 Kotlin 生命周期与交互协作者：冷启动待交接缓存、Edge-to-Edge 安全区转发、返回键决策及清理分发。
import top.izuna.foliamajor.android.source.DetectedVerificationLink
import top.izuna.foliamajor.android.source.SoundCloudOAuthManager
import top.izuna.foliamajor.android.source.SourceWebLoginPolicy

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

    fun hasPendingOAuthCallback(): Boolean = pendingOAuthCallbackUrl != null

    fun hasPendingVerificationLink(): Boolean = pendingVerificationLink != null

    fun hasPendingSharedContent(): Boolean = pendingSharedContent != null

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
        val forwardedInsets = if (imeVisible && activeInsets.bottom != 0) {
            activeInsets.copy(bottom = 0)
        } else {
            activeInsets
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
        )
        return EdgeToEdgeDispatchPlan(
            decorBottomPaddingPx = decorBottomPaddingPx,
            forwardedInsets = forwardedInsets,
            systemBarsState = state,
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

    fun shouldEvictIdleConnections(level: Int): Boolean = level >= TRIM_MEMORY_RUNNING_LOW

    fun handleTrimMemory(
        level: Int,
        executeAsync: (Runnable) -> Unit,
        evictIdleConnections: () -> Unit,
    ): Boolean {
        if (!shouldEvictIdleConnections(level)) return false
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
