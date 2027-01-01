package top.izuna.foliamajor.android

import android.app.Activity
import com.getcapacitor.JSObject
import com.getcapacitor.PluginCall
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Protocol
import okhttp3.Response
import okhttp3.ResponseBody.Companion.toResponseBody
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import top.izuna.foliamajor.android.ai.InMemoryAesGcmCipher
import top.izuna.foliamajor.android.ai.KeyValueStorage
import top.izuna.foliamajor.android.source.AndroidSourceHttpProxy
import top.izuna.foliamajor.android.source.AndroidSourceSecretStore
import top.izuna.foliamajor.android.source.BrowserLaunchMode
import top.izuna.foliamajor.android.source.BrowserLaunchResult
import top.izuna.foliamajor.android.source.SoundCloudOAuthConfig
import top.izuna.foliamajor.android.source.SoundCloudOAuthManager
import top.izuna.foliamajor.android.source.SourceWebViewLoginDialog
import java.io.IOException
import java.net.URI
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference
import javax.crypto.KeyGenerator

// PluginSourceAuthCoordinator 纯 JVM 单元测试：覆盖音源 HTTP 代理、凭据接口、Web 登录三条路由、Custom Tabs OAuth 状态机与错误码映射。
class PluginSourceAuthCoordinatorTest {

    private class CapturingPluginCall(
        methodName: String,
        data: JSObject = JSObject(),
    ) : PluginCall(null, "FoliaAndroid", "cb-source-auth", methodName, data) {
        val resolvedLatch = CountDownLatch(1)
        val rejectedLatch = CountDownLatch(1)
        val resolveCount = AtomicInteger(0)
        val rejectCount = AtomicInteger(0)
        val resolvedData = AtomicReference<JSObject?>()
        val rejectedMessage = AtomicReference<String?>()

        override fun resolve() {
            resolveCount.incrementAndGet()
            resolvedLatch.countDown()
        }

        override fun resolve(data: JSObject?) {
            resolveCount.incrementAndGet()
            resolvedData.set(data)
            resolvedLatch.countDown()
        }

        override fun reject(msg: String?) {
            rejectCount.incrementAndGet()
            rejectedMessage.set(msg)
            rejectedLatch.countDown()
        }

        override fun reject(msg: String?, ex: Exception?) {
            rejectCount.incrementAndGet()
            rejectedMessage.set(msg)
            rejectedLatch.countDown()
        }
    }

    private class ThreadSafeStorage : KeyValueStorage {
        private val map = ConcurrentHashMap<String, String>()
        override fun getString(key: String): String? = map[key]
        override fun putString(key: String, value: String) {
            map[key] = value
        }
        override fun remove(key: String) {
            map.remove(key)
        }
    }

    private class FailingStorage(private val msg: String) : KeyValueStorage {
        override fun getString(key: String): String? = throw IOException(msg)
        override fun putString(key: String, value: String) = throw IOException(msg)
        override fun remove(key: String) = throw IOException(msg)
    }

    private class FakeHostActivity(
        var finishingState: Boolean = false,
        var destroyedState: Boolean = false,
    ) : Activity() {
        override fun isFinishing(): Boolean = finishingState
        override fun isDestroyed(): Boolean = destroyedState
    }

    private fun newCipher(): InMemoryAesGcmCipher {
        val key = KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()
        return InMemoryAesGcmCipher(key)
    }

    private fun configuredOAuthConfig(): SoundCloudOAuthConfig = SoundCloudOAuthConfig(
        clientId = "sc-client-id",
        clientSecret = "sc-client-secret",
        redirectUri = "folia://auth/soundcloud/callback",
    )

    private fun unconfiguredOAuthConfig(): SoundCloudOAuthConfig = SoundCloudOAuthConfig(
        clientId = "",
        clientSecret = "",
        redirectUri = "",
    )

    private fun newRuntime(
        activity: Activity? = null,
        events: CopyOnWriteArrayList<Pair<String, JSObject>> = CopyOnWriteArrayList(),
        nowMs: AtomicLong = AtomicLong(1_750_000_000_000L),
    ): PluginBridgeRuntime = PluginBridgeRuntime(
        activityProvider = { activity },
        notifyListenersInvoker = { name, payload, _ -> events.add(name to payload) },
        warnLogger = { _, _ -> },
        errorLogger = { _, _ -> },
    ).apply {
        isOnMainThreadOverride = { false }
        mainThreadPosterOverride = { it.run() }
        mainThreadDelayedPosterOverride = { _, _ -> }
        mainThreadRemoveCallbackOverride = {}
        clockMsOverride = { nowMs.get() }
    }

    @Suppress("UNCHECKED_CAST")
    private fun invokeDialogOnFinished(dialog: SourceWebViewLoginDialog, authenticated: Boolean, cancelled: Boolean) {
        val field = SourceWebViewLoginDialog::class.java.getDeclaredField("onFinished")
        field.isAccessible = true
        val callback = field.get(dialog) as (Boolean, Boolean) -> Unit
        callback(authenticated, cancelled)
    }

    private fun extractState(authorizeUrl: String): String =
        URI(authorizeUrl).rawQuery.split('&').first { it.startsWith("state=") }.substringAfter("state=")

    @Test
    fun sourceHttpRequestAppliesDefaultsFiltersHeadersAndSerializesPayload() {
        val runtime = newRuntime()
        val store = AndroidSourceSecretStore(ThreadSafeStorage(), newCipher())
        store.saveCookie("bandcamp", "identity=test-cookie")

        val capturedMethod = AtomicReference<String>()
        val capturedHeaders = AtomicReference<Map<String, String>>()
        val capturedTimeoutMs = AtomicInteger(0)
        val okClient = OkHttpClient.Builder()
            .addInterceptor { chain ->
                val req = chain.request()
                capturedMethod.set(req.method)
                capturedTimeoutMs.set(chain.readTimeoutMillis())
                capturedHeaders.set(req.headers.names().associateWith { req.header(it).orEmpty() })
                Response.Builder()
                    .request(req)
                    .protocol(Protocol.HTTP_1_1)
                    .code(200)
                    .message("OK")
                    .header("Content-Type", "application/json; charset=utf-8")
                    .body("""{"items":[1,2]}""".toResponseBody("application/json".toMediaType()))
                    .build()
            }
            .build()
        val coordinator = PluginSourceAuthCoordinator(
            runtime = runtime,
            sourceSecretStoreOverride = store,
            sourceHttpProxyOverride = AndroidSourceHttpProxy(secretStore = store, baseClient = okClient),
        )
        try {
            val okCall = CapturingPluginCall(
                "sourceHttpRequest",
                JSObject().apply {
                    put("sourceId", "bandcamp")
                    put("url", "https://bandcamp.com/api/collection")
                    put("headers", JSObject().put("Accept", "application/json").put("Referer", ""))
                },
            )
            coordinator.sourceHttpRequest(okCall)
            assertTrue(okCall.resolvedLatch.await(5, TimeUnit.SECONDS))
            val payload = checkNotNull(okCall.resolvedData.get())
            assertTrue(payload.getBoolean("ok"))
            assertEquals(200, payload.getInt("status"))
            assertEquals("OK", payload.getString("statusText"))
            assertEquals("""{"items":[1,2]}""", payload.getString("bodyText"))
            assertTrue(payload.getString("contentType").orEmpty().contains("application/json"))
            assertEquals("https://bandcamp.com/api/collection", payload.getString("finalUrl"))
            assertTrue(payload.getLong("durationMs") >= 0L)
            assertFalse(payload.has("errorCode"))
            assertFalse(payload.has("errorMessage"))

            assertEquals("GET", capturedMethod.get())
            assertEquals(30_000, capturedTimeoutMs.get())
            val headers = checkNotNull(capturedHeaders.get())
            assertEquals("application/json", headers["Accept"])
            assertNull(headers["Referer"])
            assertTrue(headers["Cookie"].orEmpty().contains("identity=test-cookie"))

            val blockedCall = CapturingPluginCall(
                "sourceHttpRequest",
                JSObject().put("sourceId", "bandcamp").put("url", "https://evil.example.com/blocked"),
            )
            coordinator.sourceHttpRequest(blockedCall)
            assertTrue(blockedCall.resolvedLatch.await(5, TimeUnit.SECONDS))
            val errPayload = checkNotNull(blockedCall.resolvedData.get())
            assertFalse(errPayload.getBoolean("ok"))
            assertNotNull(errPayload.getString("errorCode"))
            assertNotNull(errPayload.getString("errorMessage"))
        } finally {
            runtime.shutdownExecutors()
        }
    }

    @Test
    fun sourceHttpRequestSilentlyReturnsWhenCancelledOrDestroyed() {
        val runtime = newRuntime()
        val store = AndroidSourceSecretStore(ThreadSafeStorage(), newCipher())
        val cancelReached = CountDownLatch(1)
        val cancelClient = OkHttpClient.Builder()
            .addInterceptor { chain ->
                chain.call().cancel()
                cancelReached.countDown()
                throw IOException("Canceled")
            }
            .build()
        val coordinator = PluginSourceAuthCoordinator(
            runtime = runtime,
            sourceSecretStoreOverride = store,
            sourceHttpProxyOverride = AndroidSourceHttpProxy(secretStore = store, baseClient = cancelClient),
        )
        try {
            val cancelledCall = CapturingPluginCall(
                "sourceHttpRequest",
                JSObject().put("sourceId", "bandcamp").put("url", "https://bandcamp.com/api/cancel"),
            )
            coordinator.sourceHttpRequest(cancelledCall)
            assertTrue(cancelReached.await(5, TimeUnit.SECONDS))
            assertFalse(cancelledCall.resolvedLatch.await(150, TimeUnit.MILLISECONDS))
            assertEquals(0, cancelledCall.resolveCount.get())
            assertEquals(0, cancelledCall.rejectCount.get())

            val destroyReached = CountDownLatch(1)
            val destroyClient = OkHttpClient.Builder()
                .addInterceptor { chain ->
                    runtime.isDestroyed.set(true)
                    destroyReached.countDown()
                    Response.Builder()
                        .request(chain.request())
                        .protocol(Protocol.HTTP_1_1)
                        .code(200)
                        .message("OK")
                        .body("ok".toResponseBody("text/plain".toMediaType()))
                        .build()
                }
                .build()
            coordinator.sourceHttpProxyOverride = AndroidSourceHttpProxy(secretStore = store, baseClient = destroyClient)
            val destroyCall = CapturingPluginCall(
                "sourceHttpRequest",
                JSObject().put("sourceId", "bandcamp").put("url", "https://bandcamp.com/api/destroy"),
            )
            coordinator.sourceHttpRequest(destroyCall)
            assertTrue(destroyReached.await(5, TimeUnit.SECONDS))
            assertFalse(destroyCall.resolvedLatch.await(150, TimeUnit.MILLISECONDS))
            assertEquals(0, destroyCall.resolveCount.get())
            assertEquals(0, destroyCall.rejectCount.get())
        } finally {
            runtime.shutdownExecutors()
        }
    }

    @Test
    fun getSourceAuthStatusAndSaveSourceCookieValidateAndHandleStorageFailures() {
        val runtime = newRuntime()
        val store = AndroidSourceSecretStore(ThreadSafeStorage(), newCipher())
        val proxy = AndroidSourceHttpProxy(secretStore = store, baseClient = OkHttpClient())
        val coordinator = PluginSourceAuthCoordinator(
            runtime = runtime,
            sourceSecretStoreOverride = store,
            sourceHttpProxyOverride = proxy,
        )
        try {
            val badStatusCall = CapturingPluginCall("getSourceAuthStatus", JSObject().put("sourceId", "invalid-id!"))
            coordinator.getSourceAuthStatus(badStatusCall)
            assertEquals("Unsupported source id", badStatusCall.rejectedMessage.get())

            val badSaveCall = CapturingPluginCall(
                "saveSourceCookie",
                JSObject().apply {
                    put("sourceId", "unknown-source")
                    put("cookie", "a=1")
                },
            )
            coordinator.saveSourceCookie(badSaveCall)
            assertEquals("Unsupported source id", badSaveCall.rejectedMessage.get())

            val emptyStatusCall = CapturingPluginCall("getSourceAuthStatus", JSObject().put("sourceId", "bandcamp"))
            coordinator.getSourceAuthStatus(emptyStatusCall)
            assertTrue(emptyStatusCall.resolvedLatch.await(5, TimeUnit.SECONDS))
            val emptyStatus = checkNotNull(emptyStatusCall.resolvedData.get())
            assertEquals("bandcamp", emptyStatus.getString("sourceId"))
            assertFalse(emptyStatus.getBoolean("hasCookie"))
            assertEquals(JSObject.NULL, emptyStatus.get("updatedAt"))

            val saveCall = CapturingPluginCall(
                "saveSourceCookie",
                JSObject().apply {
                    put("sourceId", "bandcamp")
                    put("cookie", "identity=saved-token")
                },
            )
            coordinator.saveSourceCookie(saveCall)
            assertTrue(saveCall.resolvedLatch.await(5, TimeUnit.SECONDS))
            val savedStatus = checkNotNull(saveCall.resolvedData.get())
            assertTrue(savedStatus.getBoolean("hasCookie"))
            assertFalse(savedStatus.isNull("updatedAt"))

            // Storage failure triggers safeReject
            coordinator.sourceSecretStoreOverride = AndroidSourceSecretStore(FailingStorage("disk err"), newCipher())
            val failingStatusCall = CapturingPluginCall("getSourceAuthStatus", JSObject().put("sourceId", "bandcamp"))
            coordinator.getSourceAuthStatus(failingStatusCall)
            assertTrue(failingStatusCall.rejectedLatch.await(5, TimeUnit.SECONDS))
            assertEquals("Failed to read source auth status", failingStatusCall.rejectedMessage.get())

            val failingSaveCall = CapturingPluginCall(
                "saveSourceCookie",
                JSObject().apply {
                    put("sourceId", "bandcamp")
                    put("cookie", "identity=fail")
                },
            )
            coordinator.saveSourceCookie(failingSaveCall)
            assertTrue(failingSaveCall.rejectedLatch.await(5, TimeUnit.SECONDS))
            assertEquals("Failed to save source cookie", failingSaveCall.rejectedMessage.get())
        } finally {
            runtime.shutdownExecutors()
        }
    }

    @Test
    fun openSourceWebLoginRoutesNotConfiguredAndEmbeddedWebViewWithSingleResolveGuard() {
        val host = FakeHostActivity()
        val runtime = newRuntime(activity = host)
        val store = AndroidSourceSecretStore(ThreadSafeStorage(), newCipher())
        val proxy = AndroidSourceHttpProxy(secretStore = store, baseClient = OkHttpClient())
        val unconfiguredManager = SoundCloudOAuthManager(
            config = unconfiguredOAuthConfig(),
            secretStore = store,
            pendingStorage = ThreadSafeStorage(),
        )
        val coordinator = PluginSourceAuthCoordinator(
            runtime = runtime,
            sourceSecretStoreOverride = store,
            sourceHttpProxyOverride = proxy,
            soundCloudOAuthManagerOverride = unconfiguredManager,
        )
        try {
            // 1) OAUTH_NOT_CONFIGURED route
            val notConfiguredCall = CapturingPluginCall("openSourceWebLogin", JSObject().put("sourceId", "soundcloud"))
            coordinator.openSourceWebLogin(notConfiguredCall)
            assertTrue(notConfiguredCall.resolvedLatch.await(5, TimeUnit.SECONDS))
            val ncPayload = checkNotNull(notConfiguredCall.resolvedData.get())
            assertEquals("failed", ncPayload.getString("status"))
            assertEquals(BrowserLaunchResult.ERROR_NOT_CONFIGURED, ncPayload.getString("errorCode"))
            assertEquals(JSObject.NULL, ncPayload.get("browserPackage"))

            // 2) EMBEDDED_WEBVIEW route: authenticated, cancelled, failed + single-resolve guard
            val outcomes = listOf(
                Triple(true, false, "authenticated"),
                Triple(false, true, "cancelled"),
                Triple(false, false, "failed"),
            )
            for ((auth, cancel, expectedStatus) in outcomes) {
                val capturedDialog = AtomicReference<SourceWebViewLoginDialog?>()
                coordinator.loginDialogShower = { dialog -> capturedDialog.set(dialog) }
                val webCall = CapturingPluginCall("openSourceWebLogin", JSObject().put("sourceId", "bandcamp"))
                coordinator.openSourceWebLogin(webCall)
                val dialog = checkNotNull(capturedDialog.get())
                invokeDialogOnFinished(dialog, auth, cancel)
                invokeDialogOnFinished(dialog, !auth, !cancel)
                assertTrue(webCall.resolvedLatch.await(5, TimeUnit.SECONDS))
                assertEquals(1, webCall.resolveCount.get())
                assertEquals(expectedStatus, webCall.resolvedData.get()?.getString("status"))
            }
        } finally {
            SourceWebViewLoginDialog.dismissActive()
            runtime.shutdownExecutors()
        }
    }

    @Test
    fun startSoundCloudCustomTabsOAuthSupersedesOldCallAndHandlesBeginFailures() {
        val host = FakeHostActivity()
        val runtime = newRuntime(activity = host)
        val store = AndroidSourceSecretStore(ThreadSafeStorage(), newCipher())
        val proxy = AndroidSourceHttpProxy(secretStore = store, baseClient = OkHttpClient())
        val manager = SoundCloudOAuthManager(
            config = configuredOAuthConfig(),
            secretStore = store,
            pendingStorage = ThreadSafeStorage(),
        )
        val coordinator = PluginSourceAuthCoordinator(
            runtime = runtime,
            sourceSecretStoreOverride = store,
            sourceHttpProxyOverride = proxy,
            soundCloudOAuthManagerOverride = manager,
        )
        try {
            val launchedUrls = CopyOnWriteArrayList<String>()
            val launchLatch = CountDownLatch(1)
            coordinator.customTabsLauncher = { _, url ->
                launchedUrls.add(url)
                launchLatch.countDown()
                BrowserLaunchResult(launched = true, mode = BrowserLaunchMode.CUSTOM_TABS, browserPackage = "com.android.chrome", url = url)
            }

            val firstCall = CapturingPluginCall("openSourceWebLogin", JSObject().put("sourceId", "soundcloud"))
            coordinator.openSourceWebLogin(firstCall)

            val secondCall = CapturingPluginCall("openSourceWebLogin", JSObject().put("sourceId", "soundcloud"))
            coordinator.openSourceWebLogin(secondCall)

            assertTrue(firstCall.resolvedLatch.await(5, TimeUnit.SECONDS))
            assertEquals("cancelled", firstCall.resolvedData.get()?.getString("status"))
            assertTrue(coordinator.hasPendingSoundCloudOAuthCall())
            assertTrue(launchLatch.await(5, TimeUnit.SECONDS))
            assertTrue(launchedUrls.isNotEmpty())

            // beginAuthorization() throws when configured -> clears pending session and returns oauth_failed
            val removeCount = AtomicInteger(0)
            val failPutStorage = object : KeyValueStorage {
                override fun getString(key: String): String? = null
                override fun putString(key: String, value: String) = throw IOException("pending write failed")
                override fun remove(key: String) {
                    removeCount.incrementAndGet()
                }
            }
            val failingPendingManager = SoundCloudOAuthManager(
                config = configuredOAuthConfig(),
                secretStore = store,
                pendingStorage = failPutStorage,
            )
            coordinator.soundCloudOAuthManagerOverride = failingPendingManager
            val failBeginCall = CapturingPluginCall("openSourceWebLogin", JSObject().put("sourceId", "soundcloud"))
            coordinator.openSourceWebLogin(failBeginCall)
            assertTrue(failBeginCall.resolvedLatch.await(5, TimeUnit.SECONDS))
            assertEquals("failed", failBeginCall.resolvedData.get()?.getString("status"))
            assertEquals("oauth_failed", failBeginCall.resolvedData.get()?.getString("errorCode"))
            assertEquals(1, removeCount.get())
            assertFalse(coordinator.hasPendingSoundCloudOAuthCall())

            // beginAuthorization() throws when unconfigured -> returns not_configured
            val unconfiguredManager = SoundCloudOAuthManager(
                config = unconfiguredOAuthConfig(),
                secretStore = store,
                pendingStorage = ThreadSafeStorage(),
            )
            coordinator.soundCloudOAuthManagerOverride = unconfiguredManager
            val unconfiguredCall = CapturingPluginCall("openSourceWebLogin", JSObject().put("sourceId", "soundcloud"))
            val startMethod = PluginSourceAuthCoordinator::class.java.getDeclaredMethod(
                "startSoundCloudCustomTabsOAuth",
                Activity::class.java,
                PluginCall::class.java,
            )
            startMethod.isAccessible = true
            startMethod.invoke(coordinator, host, unconfiguredCall)
            assertTrue(unconfiguredCall.resolvedLatch.await(5, TimeUnit.SECONDS))
            assertEquals("failed", unconfiguredCall.resolvedData.get()?.getString("status"))
            assertEquals(BrowserLaunchResult.ERROR_NOT_CONFIGURED, unconfiguredCall.resolvedData.get()?.getString("errorCode"))
        } finally {
            runtime.shutdownExecutors()
        }
    }

    @Test
    fun startSoundCloudCustomTabsOAuthHandlesDestroyedActivityOrphanSessionAndLaunchFailure() {
        val pendingUiAction = AtomicReference<Runnable?>()
        val uiPosted = AtomicReference(CountDownLatch(1))
        val host = FakeHostActivity()
        val runtime = newRuntime(activity = host).apply {
            mainThreadPosterOverride = { runnable ->
                pendingUiAction.set(runnable)
                uiPosted.get().countDown()
            }
        }
        val store = AndroidSourceSecretStore(ThreadSafeStorage(), newCipher())
        val proxy = AndroidSourceHttpProxy(secretStore = store, baseClient = OkHttpClient())
        val manager = SoundCloudOAuthManager(
            config = configuredOAuthConfig(),
            secretStore = store,
            pendingStorage = ThreadSafeStorage(),
        )
        val coordinator = PluginSourceAuthCoordinator(
            runtime = runtime,
            sourceSecretStoreOverride = store,
            sourceHttpProxyOverride = proxy,
            soundCloudOAuthManagerOverride = manager,
        )
        try {
            // 1) Activity destroyed before UI thread runs -> clears pending session + oauth_failed
            val destroyedHostCall = CapturingPluginCall("openSourceWebLogin", JSObject().put("sourceId", "soundcloud"))
            coordinator.openSourceWebLogin(destroyedHostCall)
            assertTrue(uiPosted.get().await(5, TimeUnit.SECONDS))
            assertTrue(manager.hasActivePendingSession())
            host.destroyedState = true
            checkNotNull(pendingUiAction.get()).run()
            assertTrue(destroyedHostCall.resolvedLatch.await(5, TimeUnit.SECONDS))
            assertEquals("failed", destroyedHostCall.resolvedData.get()?.getString("status"))
            assertEquals("oauth_failed", destroyedHostCall.resolvedData.get()?.getString("errorCode"))
            assertFalse(manager.hasActivePendingSession())

            // 2) Call cleared before UI thread runs -> orphan session cleared, launcher not invoked
            host.destroyedState = false
            uiPosted.set(CountDownLatch(1))
            val launcherInvoked = AtomicBoolean(false)
            coordinator.customTabsLauncher = { _, _ ->
                launcherInvoked.set(true)
                BrowserLaunchResult(launched = true, mode = BrowserLaunchMode.CUSTOM_TABS)
            }
            val orphanCall = CapturingPluginCall("openSourceWebLogin", JSObject().put("sourceId", "soundcloud"))
            coordinator.openSourceWebLogin(orphanCall)
            assertTrue(uiPosted.get().await(5, TimeUnit.SECONDS))
            assertTrue(manager.hasActivePendingSession())
            coordinator.setPendingSoundCloudOAuthCallForTest(null)
            checkNotNull(pendingUiAction.get()).run()
            runtime.pluginIoExecutor.submit {}.get(5, TimeUnit.SECONDS)
            assertFalse(launcherInvoked.get())
            assertFalse(manager.hasActivePendingSession())

            // 3) Launch failure preserves non-blank recoveryUrl and forwards errorCode + browserPackage
            runtime.mainThreadPosterOverride = { it.run() }
            coordinator.customTabsLauncher = { _, url ->
                BrowserLaunchResult(
                    launched = false,
                    mode = BrowserLaunchMode.NONE,
                    browserPackage = "com.android.chrome",
                    errorCode = BrowserLaunchResult.ERROR_LAUNCH_FAILED,
                    url = url,
                )
            }
            val launchFailCall = CapturingPluginCall("openSourceWebLogin", JSObject().put("sourceId", "soundcloud"))
            coordinator.openSourceWebLogin(launchFailCall)
            assertTrue(launchFailCall.resolvedLatch.await(5, TimeUnit.SECONDS))
            val failPayload = checkNotNull(launchFailCall.resolvedData.get())
            assertEquals("failed", failPayload.getString("status"))
            assertEquals(BrowserLaunchResult.ERROR_LAUNCH_FAILED, failPayload.getString("errorCode"))
            assertEquals("com.android.chrome", failPayload.getString("browserPackage"))
            assertTrue(failPayload.getString("url").orEmpty().startsWith("https://"))
            assertTrue("Pending session must be preserved when recoveryUrl is non-blank", manager.hasActivePendingSession())
        } finally {
            runtime.shutdownExecutors()
        }
    }

    private fun newOAuthTokenHttpClient(httpMode: AtomicReference<String>): OkHttpClient = OkHttpClient.Builder()
        .addInterceptor { chain ->
            when (httpMode.get()) {
                "http-500" -> Response.Builder()
                    .request(chain.request())
                    .protocol(Protocol.HTTP_1_1)
                    .code(500)
                    .message("Server Error")
                    .body("err".toResponseBody("text/plain".toMediaType()))
                    .build()
                "network" -> throw IOException("network down")
                "invalid-json" -> Response.Builder()
                    .request(chain.request())
                    .protocol(Protocol.HTTP_1_1)
                    .code(200)
                    .message("OK")
                    .body("{not-json".toResponseBody("application/json".toMediaType()))
                    .build()
                else -> Response.Builder()
                    .request(chain.request())
                    .protocol(Protocol.HTTP_1_1)
                    .code(200)
                    .message("OK")
                    .body("""{"access_token":"sc-tok","refresh_token":"sc-ref","expires_in":3600}""".toResponseBody("application/json".toMediaType()))
                    .build()
            }
        }
        .build()

    @Test
    fun handleIncomingSoundCloudOAuthCallbackMapsAllFailureCodesAndCancel() {
        val runtime = newRuntime()
        val store = AndroidSourceSecretStore(ThreadSafeStorage(), newCipher())
        val httpMode = AtomicReference("ok")
        val manager = SoundCloudOAuthManager(
            config = configuredOAuthConfig(),
            secretStore = store,
            pendingStorage = ThreadSafeStorage(),
            httpClient = newOAuthTokenHttpClient(httpMode),
        )
        val coordinator = PluginSourceAuthCoordinator(
            runtime = runtime,
            sourceSecretStoreOverride = store,
            soundCloudOAuthManagerOverride = manager,
        )
        try {
            fun runCallback(callbackUrl: String): CapturingPluginCall {
                val call = CapturingPluginCall("openSourceWebLogin", JSObject().put("sourceId", "soundcloud"))
                coordinator.setPendingSoundCloudOAuthCallForTest(call)
                coordinator.handleIncomingSoundCloudOAuthCallback(callbackUrl)
                assertTrue(call.resolvedLatch.await(5, TimeUnit.SECONDS))
                return call
            }

            httpMode.set("http-500")
            assertEquals(
                "token_exchange_failed",
                runCallback("folia://auth/soundcloud/callback?code=c1&state=${extractState(manager.beginAuthorization())}")
                    .resolvedData.get()?.getString("errorCode"),
            )

            httpMode.set("network")
            assertEquals(
                "token_exchange_failed",
                runCallback("folia://auth/soundcloud/callback?code=c2&state=${extractState(manager.beginAuthorization())}")
                    .resolvedData.get()?.getString("errorCode"),
            )

            httpMode.set("invalid-json")
            assertEquals(
                "token_exchange_failed",
                runCallback("folia://auth/soundcloud/callback?code=c3&state=${extractState(manager.beginAuthorization())}")
                    .resolvedData.get()?.getString("errorCode"),
            )

            assertEquals(
                "oauth_failed",
                runCallback("folia://auth/soundcloud/callback?state=${extractState(manager.beginAuthorization())}")
                    .resolvedData.get()?.getString("errorCode"),
            )

            val deniedPayload = checkNotNull(
                runCallback("folia://auth/soundcloud/callback?error=access_denied&state=${extractState(manager.beginAuthorization())}")
                    .resolvedData.get(),
            )
            assertEquals("cancelled", deniedPayload.getString("status"))
            assertFalse(deniedPayload.has("errorCode"))
            assertFalse(deniedPayload.has("errorMessage"))

            coordinator.soundCloudOAuthManagerOverride = SoundCloudOAuthManager(
                config = unconfiguredOAuthConfig(),
                secretStore = store,
                pendingStorage = ThreadSafeStorage(),
            )
            assertEquals(
                BrowserLaunchResult.ERROR_NOT_CONFIGURED,
                runCallback("folia://auth/soundcloud/callback?code=x&state=y").resolvedData.get()?.getString("errorCode"),
            )
        } finally {
            runtime.shutdownExecutors()
        }
    }

    @Test
    fun handleIncomingSoundCloudOAuthCallbackIgnoresInvalidAndStateMismatchThenCompletes() {
        val runtime = newRuntime()
        val store = AndroidSourceSecretStore(ThreadSafeStorage(), newCipher())
        val httpMode = AtomicReference("ok")
        val manager = SoundCloudOAuthManager(
            config = configuredOAuthConfig(),
            secretStore = store,
            pendingStorage = ThreadSafeStorage(),
            httpClient = newOAuthTokenHttpClient(httpMode),
        )
        val coordinator = PluginSourceAuthCoordinator(
            runtime = runtime,
            sourceSecretStoreOverride = store,
            soundCloudOAuthManagerOverride = manager,
        )
        try {
            val stateValid = extractState(manager.beginAuthorization())
            val pendingCall = CapturingPluginCall("openSourceWebLogin", JSObject().put("sourceId", "soundcloud"))
            coordinator.setPendingSoundCloudOAuthCallForTest(pendingCall)

            coordinator.handleIncomingSoundCloudOAuthCallback("https://wrong.example.com/callback?code=x&state=$stateValid")
            val invalidDeadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5)
            while (coordinator.currentSoundCloudOAuthPhaseForTest() != FoliaAndroidPlugin.SoundCloudOAuthPhase.AWAITING_CALLBACK &&
                System.nanoTime() < invalidDeadline
            ) {
                Thread.yield()
            }
            assertEquals(FoliaAndroidPlugin.SoundCloudOAuthPhase.AWAITING_CALLBACK, coordinator.currentSoundCloudOAuthPhaseForTest())
            assertEquals(0, pendingCall.resolveCount.get())

            coordinator.handleIncomingSoundCloudOAuthCallback("folia://auth/soundcloud/callback?code=x&state=wrong-state")
            val mismatchDeadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(5)
            while (coordinator.currentSoundCloudOAuthPhaseForTest() != FoliaAndroidPlugin.SoundCloudOAuthPhase.AWAITING_CALLBACK &&
                System.nanoTime() < mismatchDeadline
            ) {
                Thread.yield()
            }
            assertEquals(FoliaAndroidPlugin.SoundCloudOAuthPhase.AWAITING_CALLBACK, coordinator.currentSoundCloudOAuthPhaseForTest())
            assertEquals(0, pendingCall.resolveCount.get())

            coordinator.handleIncomingSoundCloudOAuthCallback("folia://auth/soundcloud/callback?code=ok&state=$stateValid")
            assertTrue(pendingCall.resolvedLatch.await(5, TimeUnit.SECONDS))
            assertEquals("authenticated", pendingCall.resolvedData.get()?.getString("status"))
        } finally {
            runtime.shutdownExecutors()
        }
    }
}
