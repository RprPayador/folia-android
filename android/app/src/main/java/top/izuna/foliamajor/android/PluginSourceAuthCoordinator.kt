package top.izuna.foliamajor.android

import android.app.Activity
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import com.getcapacitor.JSObject
import com.getcapacitor.PluginCall
import org.json.JSONObject
import top.izuna.foliamajor.android.source.AndroidSourceHttpProxy
import top.izuna.foliamajor.android.source.AndroidSourceSecretStore
import top.izuna.foliamajor.android.source.BrowserLaunchResult
import top.izuna.foliamajor.android.source.CustomTabsLauncher
import top.izuna.foliamajor.android.source.DetectedVerificationLink
import top.izuna.foliamajor.android.source.SoundCloudOAuthConfig
import top.izuna.foliamajor.android.source.SoundCloudOAuthExchangeResult
import top.izuna.foliamajor.android.source.SoundCloudOAuthManager
import top.izuna.foliamajor.android.source.SoundCloudWebLoginRoute
import top.izuna.foliamajor.android.source.SourceCredentialStatus
import top.izuna.foliamajor.android.source.SourceExternalAppRegistry
import top.izuna.foliamajor.android.source.SourceProxyPolicy
import top.izuna.foliamajor.android.source.SourceProxyRequest
import top.izuna.foliamajor.android.source.SourceWebLoginPolicy
import top.izuna.foliamajor.android.source.SourceWebViewLoginDialog
import java.util.Locale
import java.util.concurrent.ExecutorService
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong

// 音源代理与认证协作者：负责音源 HTTP 代理、凭据存储、SoundCloud OAuth 状态机、内嵌 WebView 登录与官方客户端拉起。
internal class PluginSourceAuthCoordinator(
    private val runtime: PluginBridgeRuntime,
    var sourceSecretStoreOverride: AndroidSourceSecretStore? = null,
    var sourceHttpProxyOverride: AndroidSourceHttpProxy? = null,
    var soundCloudOAuthManagerOverride: SoundCloudOAuthManager? = null,
    var clearPolicyCookiesOverride: ((String) -> Unit)? = null,
) {
    companion object {
        const val SOURCE_AUTH_CHANGED_BROWSER_EVENT = "folia-android-source-auth-changed"

        private val sourceAuthChangedSeq = AtomicLong(0L)

        fun nextSourceAuthChangedSeq(): Long = sourceAuthChangedSeq.incrementAndGet()

        fun buildSourceAuthChangedDispatchScript(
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

        fun shouldIgnoreSoundCloudOAuthCallbackResult(
            result: SoundCloudOAuthExchangeResult,
        ): Boolean =
            result is SoundCloudOAuthExchangeResult.Failure &&
                (result.code == "invalid-callback" || result.code == "state-mismatch")
    }

    private val sourceSecretStore: AndroidSourceSecretStore by lazy {
        AndroidSourceSecretStore.create(runtime.requireContext())
    }
    private val soundCloudOAuthManager: SoundCloudOAuthManager by lazy {
        SoundCloudOAuthManager.create(
            context = runtime.requireContext(),
            config = SoundCloudOAuthConfig(
                clientId = BuildConfig.SOUNDCLOUD_OAUTH_CLIENT_ID,
                clientSecret = BuildConfig.SOUNDCLOUD_OAUTH_CLIENT_SECRET,
                redirectUri = BuildConfig.SOUNDCLOUD_OAUTH_REDIRECT_URI,
            ),
            secretStore = resolveSourceSecretStore(),
            httpClient = FoliaHttpClients.soundCloudOAuthClient(),
            requestTag = runtime.httpScopeTag,
            onAuthCleared = ::handleSoundCloudAuthCleared,
        )
    }
    private val sourceHttpProxy: AndroidSourceHttpProxy by lazy {
        AndroidSourceHttpProxy(
            secretStore = resolveSourceSecretStore(),
            baseClient = FoliaHttpClients.sourceApiClient(),
            authCookieResolver = { sourceId, failedToken ->
                if (sourceId.equals(SoundCloudOAuthManager.SOURCE_ID, ignoreCase = true)) {
                    resolveSoundCloudOAuthManager().refreshAndGetCookie(failedToken)
                } else {
                    null
                }
            },
            requestTag = runtime.httpScopeTag,
        )
    }

    private val oauthLock = Any()
    private var pendingSoundCloudOAuthCall: PluginCall? = null
    private var soundCloudOAuthPhase: FoliaAndroidPlugin.SoundCloudOAuthPhase = FoliaAndroidPlugin.SoundCloudOAuthPhase.IDLE
    private var soundCloudOAuthSessionToken: Long = 0L
    private var soundCloudOAuthLaunchedAtMs: Long = 0L
    private var oauthResumeCancelRunnable: Runnable? = null
    internal var loginDialogShower: (SourceWebViewLoginDialog) -> Unit = { it.show() }
    internal var customTabsLauncher: (Activity, String) -> BrowserLaunchResult = CustomTabsLauncher::openUrlDetailed

    private fun resolveSourceSecretStore(): AndroidSourceSecretStore = sourceSecretStoreOverride ?: sourceSecretStore
    private fun resolveSourceHttpProxy(): AndroidSourceHttpProxy = sourceHttpProxyOverride ?: sourceHttpProxy
    private fun resolveSoundCloudOAuthManager(): SoundCloudOAuthManager = soundCloudOAuthManagerOverride ?: soundCloudOAuthManager

    private fun buildSourceAuthStatusPayload(status: SourceCredentialStatus): JSObject = JSObject().apply {
        put("sourceId", status.sourceId)
        put("hasCookie", status.hasCookie)
        if (status.updatedAt != null) {
            put("updatedAt", status.updatedAt)
        } else {
            put("updatedAt", JSObject.NULL)
        }
    }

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

        runtime.submitSourceNetworkTask(call, "Source request cancelled") {
            val res = resolveSourceHttpProxy().execute(request)
            if (runtime.isDestroyed.get() || res.errorCode == "cancelled") {
                return@submitSourceNetworkTask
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
            runtime.safeResolve(call, payload, "sourceHttpRequest")
        }
    }

    fun getSourceAuthStatus(call: PluginCall) {
        val sourceId = call.getString("sourceId")?.trim().orEmpty()
        if (!AndroidSourceSecretStore.isValidSourceId(sourceId)) {
            call.reject("Unsupported source id")
            return
        }
        runtime.submitIoTask(call, "Failed to read source auth status") {
            try {
                runtime.safeResolve(
                    call,
                    buildSourceAuthStatusPayload(resolveSourceSecretStore().getStatus(sourceId)),
                    "getSourceAuthStatus",
                )
            } catch (err: Exception) {
                runtime.safeReject(call, "Failed to read source auth status", err, "getSourceAuthStatus:$sourceId")
            }
        }
    }

    fun saveSourceCookie(call: PluginCall) {
        val sourceId = call.getString("sourceId")?.trim().orEmpty()
        val cookie = call.getString("cookie") ?: ""
        if (resolveSourceHttpProxy().registry.get(sourceId) == null) {
            call.reject("Unsupported source id")
            return
        }
        runtime.submitIoTask(call, "Failed to save source cookie") {
            try {
                val status = performSaveSourceCookie(sourceId, cookie)
                runtime.safeResolve(call, buildSourceAuthStatusPayload(status), "saveSourceCookie")
            } catch (err: Exception) {
                runtime.safeReject(call, "Failed to save source cookie", err, "saveSourceCookie:$sourceId")
            }
        }
    }

    fun clearSourceAuth(call: PluginCall) {
        val sourceId = call.getString("sourceId")?.trim().orEmpty()
        val policy = resolveSourceHttpProxy().registry.get(sourceId)
        if (policy == null) {
            call.reject("Unsupported source id")
            return
        }
        runtime.submitIoTask(call, "Failed to clear source auth") {
            try {
                val status = performClearSourceAuth(sourceId)
                val payload = buildSourceAuthStatusPayload(status)
                runtime.runOnMainThread {
                    val clearOverride = clearPolicyCookiesOverride
                    if (clearOverride != null) {
                        clearOverride.invoke(policy.sourceId)
                    } else {
                        SourceWebLoginPolicy.clearPolicyCookies(policy)
                    }
                    runtime.safeResolve(call, payload, "clearSourceAuth")
                }
            } catch (err: Exception) {
                runtime.safeReject(call, "Failed to clear source auth", err, "clearSourceAuth:$sourceId")
            }
        }
    }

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
            SourceWebLoginPolicy.isVerificationUrlForSource(sourceId, it, proxy.registry)
        }
        val act = runtime.resolveActivity()
        if (act == null || act.isFinishing || act.isDestroyed) {
            call.reject("Android activity is not available for WebView login")
            return
        }
        when (
            SoundCloudOAuthManager.resolveWebLoginRoute(
                sourceId = sourceId,
                hasSafeInitialUrl = safeInitialUrl != null,
                preferEmbeddedWebView = preferEmbeddedWebView,
                isOAuthConfigured = resolveSoundCloudOAuthManager().isConfigured(),
            )
        ) {
            SoundCloudWebLoginRoute.OAUTH_CUSTOM_TABS -> {
                startSoundCloudCustomTabsOAuth(act, call)
                return
            }
            SoundCloudWebLoginRoute.OAUTH_NOT_CONFIGURED -> {
                resolveSoundCloudOAuthCall(
                    call = call,
                    status = "failed",
                    errorCode = BrowserLaunchResult.ERROR_NOT_CONFIGURED,
                )
                return
            }
            SoundCloudWebLoginRoute.EMBEDDED_WEBVIEW -> Unit
        }
        prepareEmbeddedWebLogin(sourceId)
        val resolvedOnce = AtomicBoolean(false)
        runtime.runOnMainThread {
            if (act.isFinishing || act.isDestroyed) {
                if (resolvedOnce.compareAndSet(false, true)) {
                    call.reject("Android activity is not available for WebView login")
                }
                return@runOnMainThread
            }
            SourceWebViewLoginDialog.dismissActive()
            val loginDialog = createSourceWebViewLoginDialog(
                activity = act,
                policy = policy,
                initialUrl = safeInitialUrl,
                clearExistingCookies = safeInitialUrl == null,
            ) { authenticated, cancelled ->
                if (!resolvedOnce.compareAndSet(false, true)) return@createSourceWebViewLoginDialog
                runtime.submitIoTask(call, "Failed to read source auth status") {
                    val status = resolveSourceSecretStore().getStatus(sourceId)
                    val payload = buildSourceAuthStatusPayload(status).apply {
                        put(
                            "status",
                            when {
                                authenticated -> "authenticated"
                                cancelled -> "cancelled"
                                else -> "failed"
                            },
                        )
                    }
                    runtime.safeResolve(call, payload, "openSourceWebLogin")
                }
            }
            loginDialogShower(loginDialog)
        }
    }

    /**
     * 统一处理内嵌 WebView / 验证链接与手动 Cookie 保存的凭据原子提交：
     * - SoundCloud 路径在单一 `storeLock` 事务内覆盖 Cookie 并清除旧 OAuth 元数据，随后立即作废在途刷新；
     * - 非 SoundCloud 音源保持仅写入 Cookie，不触碰或初始化 SoundCloud OAuth 管理器。
     */
    internal fun commitWebLoginCredential(
        sourceId: String,
        rawCookie: String,
        secretStore: AndroidSourceSecretStore = resolveSourceSecretStore(),
        oauthManager: SoundCloudOAuthManager? = null,
    ): SourceCredentialStatus {
        val cleanSourceId = sourceId.trim()
        if (!cleanSourceId.equals(SoundCloudOAuthManager.SOURCE_ID, ignoreCase = true)) {
            return secretStore.saveCookie(cleanSourceId, rawCookie)
        }
        val targetOAuthManager = oauthManager ?: resolveSoundCloudOAuthManager()
        return try {
            secretStore.saveCookieWithOAuthMetadata(
                sourceId = cleanSourceId,
                rawCookie = rawCookie,
                refreshToken = null,
                expiresAtMs = null,
            )
        } finally {
            targetOAuthManager.invalidateInFlightRefresh()
        }
    }

    /**
     * 受保护写入被取消/宿主销毁回滚时清理残留凭据，并在 SoundCloud 场景下同步作废在途刷新。
     */
    internal fun rollbackWebLoginCredential(
        sourceId: String,
        secretStore: AndroidSourceSecretStore = resolveSourceSecretStore(),
        oauthManager: SoundCloudOAuthManager? = null,
    ): SourceCredentialStatus {
        val cleanSourceId = sourceId.trim()
        return try {
            secretStore.clearCookie(cleanSourceId)
        } finally {
            if (cleanSourceId.equals(SoundCloudOAuthManager.SOURCE_ID, ignoreCase = true)) {
                (oauthManager ?: resolveSoundCloudOAuthManager()).invalidateInFlightRefresh()
            }
        }
    }

    internal fun createSourceWebViewLoginDialog(
        activity: Activity,
        policy: SourceProxyPolicy,
        initialUrl: String?,
        clearExistingCookies: Boolean,
        secretStore: AndroidSourceSecretStore = resolveSourceSecretStore(),
        oauthManager: SoundCloudOAuthManager? = null,
        ioExecutor: ExecutorService = runtime.pluginIoExecutor,
        onFinished: (authenticated: Boolean, cancelled: Boolean) -> Unit,
    ): SourceWebViewLoginDialog = SourceWebViewLoginDialog(
        activity = activity,
        policy = policy,
        secretStore = secretStore,
        initialUrl = initialUrl,
        clearExistingCookies = clearExistingCookies,
        ioExecutor = ioExecutor,
        credentialCommitter = { targetSourceId, rawCookie ->
            commitWebLoginCredential(
                sourceId = targetSourceId,
                rawCookie = rawCookie,
                secretStore = secretStore,
                oauthManager = oauthManager,
            )
        },
        credentialRollbacker = { targetSourceId ->
            rollbackWebLoginCredential(
                sourceId = targetSourceId,
                secretStore = secretStore,
                oauthManager = oauthManager,
            )
        },
        onFinished = onFinished,
    )

    fun performSaveSourceCookie(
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
        val targetOAuthManager = if (isSoundCloud) (oauthManager ?: resolveSoundCloudOAuthManager()) else null
        if (isSoundCloud) {
            clearPendingSoundCloudOAuthState(
                oauthManager = targetOAuthManager!!,
                offloadIo = false,
                onCancelledOAuthCall = onCancelledOAuthCall,
            )
        }
        return commitWebLoginCredential(
            sourceId = cleanSourceId,
            rawCookie = cookie,
            secretStore = secretStore,
            oauthManager = targetOAuthManager,
        )
    }

    fun performClearSourceAuth(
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
            val targetOAuthManager = oauthManager ?: resolveSoundCloudOAuthManager()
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

    fun prepareEmbeddedWebLogin(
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
            oauthManager = oauthManager ?: resolveSoundCloudOAuthManager(),
            offloadIo = runtime.isOnMainThread(),
            onCancelledOAuthCall = onCancelledOAuthCall,
        )
        return true
    }

    fun setPendingSoundCloudOAuthCallForTest(
        call: PluginCall?,
        launchedAtMs: Long = runtime.currentTimeMs(),
    ) {
        synchronized(oauthLock) {
            pendingSoundCloudOAuthCall = call
            soundCloudOAuthSessionToken++
            if (call != null) {
                soundCloudOAuthPhase = FoliaAndroidPlugin.SoundCloudOAuthPhase.AWAITING_CALLBACK
                soundCloudOAuthLaunchedAtMs = launchedAtMs
            } else {
                soundCloudOAuthPhase = FoliaAndroidPlugin.SoundCloudOAuthPhase.IDLE
                soundCloudOAuthLaunchedAtMs = 0L
            }
        }
    }

    fun currentSoundCloudOAuthPhaseForTest(): FoliaAndroidPlugin.SoundCloudOAuthPhase =
        synchronized(oauthLock) { soundCloudOAuthPhase }

    fun hasPendingSoundCloudOAuthCall(): Boolean =
        synchronized(oauthLock) { pendingSoundCloudOAuthCall != null }

    fun cancelOAuthResumeTimeout() {
        val runnable = synchronized(oauthLock) {
            val existing = oauthResumeCancelRunnable
            oauthResumeCancelRunnable = null
            existing
        }
        if (runnable != null) {
            runtime.removeMainHandlerCallback(runnable)
        }
    }

    /** 销毁时关闭登录弹窗并中止/拒绝挂起的 SoundCloud OAuth 会话。 */
    fun handleOnDestroy() {
        SourceWebViewLoginDialog.dismissForHost(runtime.resolveActivity())
        val destroyedOAuthCall = synchronized(oauthLock) {
            val pending = pendingSoundCloudOAuthCall
            pendingSoundCloudOAuthCall = null
            soundCloudOAuthPhase = FoliaAndroidPlugin.SoundCloudOAuthPhase.IDLE
            soundCloudOAuthSessionToken++
            pending
        }
        destroyedOAuthCall?.let {
            runtime.rejectCallSafelyIgnoringDestroyed(it, "OAuth authorization cancelled", "handleOnDestroy:oauth")
        }
    }

    private fun clearPendingSoundCloudOAuthState(
        oauthManager: SoundCloudOAuthManager,
        offloadIo: Boolean,
        onCancelledOAuthCall: (PluginCall) -> Unit,
    ) {
        cancelOAuthResumeTimeout()
        val cancelledCall = synchronized(oauthLock) {
            val prev = pendingSoundCloudOAuthCall
            pendingSoundCloudOAuthCall = null
            soundCloudOAuthPhase = FoliaAndroidPlugin.SoundCloudOAuthPhase.IDLE
            soundCloudOAuthSessionToken++
            prev
        }
        val cleanupTask = Runnable {
            oauthManager.clearPendingSession()
            cancelledCall?.let(onCancelledOAuthCall)
        }
        if (offloadIo) {
            runtime.submitIoTask(null) { cleanupTask.run() }
        } else {
            cleanupTask.run()
        }
    }

    private fun startSoundCloudCustomTabsOAuth(act: Activity, call: PluginCall) {
        cancelOAuthResumeTimeout()
        val supersededCall = synchronized(oauthLock) {
            val prev = pendingSoundCloudOAuthCall
            pendingSoundCloudOAuthCall = call
            soundCloudOAuthPhase = FoliaAndroidPlugin.SoundCloudOAuthPhase.AWAITING_CALLBACK
            soundCloudOAuthSessionToken++
            soundCloudOAuthLaunchedAtMs = runtime.currentTimeMs()
            prev
        }
        supersededCall?.let { prev ->
            resolveSoundCloudOAuthCall(prev, status = "cancelled")
        }
        val oauthManager = resolveSoundCloudOAuthManager()
        runtime.submitSourceNetworkTask(call, "OAuth authorization cancelled") {
            val stillActiveBeforeBegin = synchronized(oauthLock) { pendingSoundCloudOAuthCall === call }
            if (!stillActiveBeforeBegin) {
                return@submitSourceNetworkTask
            }
            val authorizeUrl = try {
                oauthManager.beginAuthorization()
            } catch (err: Exception) {
                runtime.logError("startSoundCloudCustomTabsOAuth", "Failed to begin SoundCloud OAuth authorization", err)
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
                return@submitSourceNetworkTask
            }
            runtime.runOnMainThread {
                if (runtime.isDestroyed.get()) return@runOnMainThread
                val stillActive = synchronized(oauthLock) { pendingSoundCloudOAuthCall === call }
                if (!stillActive) {
                    val shouldClearOrphan = synchronized(oauthLock) { pendingSoundCloudOAuthCall == null }
                    if (shouldClearOrphan) {
                        runtime.submitIoTask(null) { oauthManager.clearPendingSession() }
                    }
                    return@runOnMainThread
                }
                if (act.isFinishing || act.isDestroyed) {
                    val failedCall = takePendingSoundCloudOAuthCallIfSame(call)
                    failedCall?.let {
                        runtime.submitIoTask(it) {
                            oauthManager.clearPendingSession()
                            resolveSoundCloudOAuthCall(it, status = "failed", errorCode = "oauth_failed")
                        }
                    }
                    return@runOnMainThread
                }
                val launchResult = customTabsLauncher(act, authorizeUrl)
                if (!launchResult.launched) {
                    val failedCall = takePendingSoundCloudOAuthCallIfSame(call)
                    failedCall?.let {
                        val recoveryUrl = launchResult.url.ifBlank { authorizeUrl }
                        runtime.submitIoTask(it) {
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
                soundCloudOAuthPhase = FoliaAndroidPlugin.SoundCloudOAuthPhase.IDLE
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
        if (runtime.isDestroyed.get()) return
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
            runtime.safeResolve(call, payload, "resolveSoundCloudOAuthCall")
        }
        if (runtime.isOnMainThread()) {
            runtime.submitIoTask(call, "OAuth authorization cancelled", resolveTask)
        } else {
            resolveTask()
        }
    }

    fun onHostResumed() {
        val scheduledSessionToken = synchronized(oauthLock) {
            if (soundCloudOAuthPhase == FoliaAndroidPlugin.SoundCloudOAuthPhase.AWAITING_CALLBACK &&
                pendingSoundCloudOAuthCall != null &&
                (runtime.currentTimeMs() - soundCloudOAuthLaunchedAtMs) >= 300L
            ) {
                soundCloudOAuthSessionToken
            } else {
                null
            }
        } ?: return
        cancelOAuthResumeTimeout()
        val task = Runnable {
            val (abandoned, cancelledSessionToken) = synchronized(oauthLock) {
                if (soundCloudOAuthPhase != FoliaAndroidPlugin.SoundCloudOAuthPhase.AWAITING_CALLBACK ||
                    soundCloudOAuthSessionToken != scheduledSessionToken
                ) {
                    if (soundCloudOAuthSessionToken == scheduledSessionToken) {
                        oauthResumeCancelRunnable = null
                    }
                    return@synchronized null to 0L
                }
                val pending = pendingSoundCloudOAuthCall
                pendingSoundCloudOAuthCall = null
                soundCloudOAuthPhase = FoliaAndroidPlugin.SoundCloudOAuthPhase.IDLE
                soundCloudOAuthSessionToken++
                val token = soundCloudOAuthSessionToken
                oauthResumeCancelRunnable = null
                pending to token
            }
            if (abandoned != null) {
                val shouldClearSession = synchronized(oauthLock) {
                    soundCloudOAuthSessionToken == cancelledSessionToken
                }
                if (shouldClearSession) {
                    resolveSoundCloudOAuthManager().clearPendingSession()
                }
                resolveSoundCloudOAuthCall(abandoned, status = "cancelled")
            }
        }
        val scheduled = synchronized(oauthLock) {
            if (soundCloudOAuthPhase != FoliaAndroidPlugin.SoundCloudOAuthPhase.AWAITING_CALLBACK ||
                soundCloudOAuthSessionToken != scheduledSessionToken
            ) {
                false
            } else {
                oauthResumeCancelRunnable = task
                true
            }
        }
        if (scheduled) {
            runtime.postDelayedToMainHandler(task, 650L)
        }
    }

    fun handleIncomingSoundCloudOAuthCallback(rawCallbackUrl: String) {
        if (runtime.isDestroyed.get()) return
        cancelOAuthResumeTimeout()
        val sessionToken = synchronized(oauthLock) {
            if (soundCloudOAuthPhase == FoliaAndroidPlugin.SoundCloudOAuthPhase.EXCHANGING_TOKEN) {
                return
            }
            soundCloudOAuthPhase = FoliaAndroidPlugin.SoundCloudOAuthPhase.EXCHANGING_TOKEN
            soundCloudOAuthSessionToken
        }
        val oauthManager = resolveSoundCloudOAuthManager()
        val submitted = runtime.submitSourceNetworkTask(null, "OAuth authorization cancelled") {
            val result = oauthManager.completeAuthorizationFromUrl(rawCallbackUrl)
            if (runtime.isDestroyed.get()) {
                synchronized(oauthLock) {
                    if (soundCloudOAuthSessionToken == sessionToken) {
                        pendingSoundCloudOAuthCall = null
                        soundCloudOAuthPhase = FoliaAndroidPlugin.SoundCloudOAuthPhase.IDLE
                    }
                }
                return@submitSourceNetworkTask
            }
            if (shouldIgnoreSoundCloudOAuthCallbackResult(result)) {
                synchronized(oauthLock) {
                    if (soundCloudOAuthSessionToken == sessionToken &&
                        soundCloudOAuthPhase == FoliaAndroidPlugin.SoundCloudOAuthPhase.EXCHANGING_TOKEN
                    ) {
                        soundCloudOAuthPhase = if (pendingSoundCloudOAuthCall != null) {
                            FoliaAndroidPlugin.SoundCloudOAuthPhase.AWAITING_CALLBACK
                        } else {
                            FoliaAndroidPlugin.SoundCloudOAuthPhase.IDLE
                        }
                    }
                }
                return@submitSourceNetworkTask
            }
            runtime.postToMainHandler(Runnable {
                if (runtime.isDestroyed.get()) return@Runnable
                cancelOAuthResumeTimeout()
                val (matchedSession, pendingCall) = synchronized(oauthLock) {
                    if (soundCloudOAuthSessionToken != sessionToken) {
                        return@synchronized false to null
                    }
                    val current = pendingSoundCloudOAuthCall
                    pendingSoundCloudOAuthCall = null
                    soundCloudOAuthPhase = FoliaAndroidPlugin.SoundCloudOAuthPhase.IDLE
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
                    soundCloudOAuthPhase = FoliaAndroidPlugin.SoundCloudOAuthPhase.IDLE
                    current
                } else {
                    null
                }
            }
            failedCall?.let {
                if (runtime.isDestroyed.get()) {
                    runtime.rejectCallSafelyIgnoringDestroyed(
                        it,
                        "OAuth authorization cancelled",
                        "handleIncomingSoundCloudOAuthCallback",
                    )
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

    fun handleIncomingVerificationLink(link: DetectedVerificationLink) {
        if (runtime.isDestroyed.get()) return
        val act = runtime.resolveActivity()
        if (act == null || act.isFinishing || act.isDestroyed) return
        val policy = resolveSourceHttpProxy().registry.get(link.sourceId) ?: return
        prepareEmbeddedWebLogin(link.sourceId)
        runtime.runOnMainThread {
            if (runtime.isDestroyed.get() || act.isFinishing || act.isDestroyed) return@runOnMainThread
            val current = SourceWebViewLoginDialog.activeDialog
            if (current != null && current.isAttachedTo(act) && current.isHostAlive() && current.sourceId == link.sourceId) {
                current.loadVerificationUrl(link.url)
                return@runOnMainThread
            }
            if (current != null) {
                current.dismiss()
            }
            val loginDialog = createSourceWebViewLoginDialog(
                activity = act,
                policy = policy,
                initialUrl = link.url,
                clearExistingCookies = false,
            ) { authenticated, _ ->
                if (authenticated) {
                    emitSourceAuthChanged(link.sourceId, true)
                }
            }
            loginDialogShower(loginDialog)
        }
    }

    internal fun handleSoundCloudAuthCleared() {
        emitSourceAuthChanged(SoundCloudOAuthManager.SOURCE_ID, false)
    }

    private fun emitSourceAuthChanged(sourceId: String, authenticated: Boolean) {
        if (runtime.isDestroyed.get()) return
        val seq = nextSourceAuthChangedSeq()
        val payload = JSObject().apply {
            put("sourceId", sourceId)
            put("authenticated", authenticated)
            put("seq", seq)
        }
        val script = buildSourceAuthChangedDispatchScript(sourceId, authenticated, seq)
        runtime.dispatchWebViewEvent(
            operation = "emitSourceAuthChanged:$sourceId",
            eventName = "sourceAuthChanged",
            payload = payload,
            script = script,
            retainUntilConsumed = true,
        )
    }

    private fun isPackageInstalled(packageName: String): Boolean {
        return try {
            val infoOverride = runtime.packageInfoOverride
            if (infoOverride != null) {
                infoOverride.invoke(packageName)
                return true
            }
            val pm = runtime.resolvePackageManager()
            if (isAtLeastSdk(Build.VERSION_CODES.TIRAMISU, runtime.sdkIntProvider)) {
                pm.getPackageInfo(packageName, PackageManager.PackageInfoFlags.of(0))
            } else {
                @Suppress("DEPRECATION")
                pm.getPackageInfo(packageName, 0)
            }
            true
        } catch (err: Exception) {
            runtime.logWarn("isPackageInstalled", "Package lookup failed for $packageName", err)
            false
        }
    }

    fun getSourceExternalApps(call: PluginCall) {
        runtime.submitIoTask(call, "Failed to inspect installed source apps") {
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
                runtime.safeResolve(call, result, "getSourceExternalApps")
            } catch (err: Exception) {
                runtime.safeReject(call, "Failed to inspect installed source apps", err, "getSourceExternalApps")
            }
        }
    }

    fun openOfficialSourceApp(call: PluginCall) {
        val sourceId = call.getString("sourceId")?.trim().orEmpty()
        val entry = SourceExternalAppRegistry.get(sourceId)
        if (entry == null) {
            call.reject("Unsupported source id")
            return
        }
        runtime.submitIoTask(call, "Failed to open official source app") {
            val launchIntent = try {
                runtime.resolvePackageManager().getLaunchIntentForPackage(entry.packageName)
            } catch (err: Exception) {
                runtime.safeReject(call, "Failed to open official source app", err, "openOfficialSourceApp:$sourceId")
                return@submitIoTask
            }
            if (launchIntent == null) {
                runtime.safeResolve(
                    call,
                    JSObject().apply {
                        put("launched", false)
                        put("installed", false)
                        put("packageName", entry.packageName)
                    },
                    "openOfficialSourceApp",
                )
                return@submitIoTask
            }
            runtime.runOnMainThread {
                try {
                    launchIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    runtime.launchActivity(launchIntent)
                    runtime.safeResolve(
                        call,
                        JSObject().apply {
                            put("launched", true)
                            put("installed", true)
                            put("packageName", entry.packageName)
                        },
                        "openOfficialSourceApp",
                    )
                } catch (err: Exception) {
                    runtime.safeReject(call, "Failed to open official source app", err, "openOfficialSourceApp:$sourceId")
                }
            }
        }
    }
}
