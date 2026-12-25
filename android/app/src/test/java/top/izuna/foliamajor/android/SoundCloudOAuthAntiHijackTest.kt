package top.izuna.foliamajor.android

import android.content.ContextWrapper
import okhttp3.Interceptor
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
import top.izuna.foliamajor.android.source.AndroidSourceSecretStore
import top.izuna.foliamajor.android.source.BrowserLaunchMode
import top.izuna.foliamajor.android.source.BrowserLaunchResult
import top.izuna.foliamajor.android.source.BrowserPackageResolver
import top.izuna.foliamajor.android.source.CustomTabsLauncher
import top.izuna.foliamajor.android.source.SoundCloudOAuthConfig
import top.izuna.foliamajor.android.source.SoundCloudOAuthExchangeResult
import top.izuna.foliamajor.android.source.SoundCloudOAuthManager
import top.izuna.foliamajor.android.source.SoundCloudWebLoginRoute
import java.net.URI
import java.net.URLDecoder
import java.util.concurrent.ConcurrentHashMap
import javax.crypto.KeyGenerator

/**
 * Unit tests verifying SoundCloud OAuth anti-hijacking browser package resolution,
 * prohibition of bare `ACTION_VIEW` fallback, structured `no_browser_available` recovery,
 * and PKCE retry resilience after failed browser launch (GitHub Issue #46).
 */
class SoundCloudOAuthAntiHijackTest {

    private class MapStorage : KeyValueStorage {
        private val map = ConcurrentHashMap<String, String>()
        override fun getString(key: String): String? = map[key]
        override fun putString(key: String, value: String) {
            map[key] = value
        }
        override fun remove(key: String) {
            map.remove(key)
        }
    }

    private fun newSecretStore(): AndroidSourceSecretStore {
        val keyGen = KeyGenerator.getInstance("AES").apply { init(256) }
        return AndroidSourceSecretStore(MapStorage(), InMemoryAesGcmCipher(keyGen.generateKey()))
    }

    private fun testConfig(): SoundCloudOAuthConfig = SoundCloudOAuthConfig(
        clientId = "test_sc_client_id",
        clientSecret = "test_sc_client_secret",
        redirectUri = SoundCloudOAuthConfig.DEFAULT_REDIRECT_URI,
    )

    @Test
    fun prefersRealCustomTabsBrowserAndExcludesSoundCloudApp() {
        val installedHandlers = listOf(
            "com.soundcloud.android",
            "top.izuna.foliamajor.android",
            "com.android.chrome",
            "org.mozilla.firefox",
        )
        val launchedCustomTabs = mutableListOf<Pair<String, String>>()
        val launchedActionViews = mutableListOf<Pair<String, String>>()

        val result = CustomTabsLauncher.openUrlWithDeps(
            rawUrl = "https://secure.soundcloud.com/authorize?client_id=abc&state=xyz",
            candidatesProvider = {
                BrowserPackageResolver.resolveLaunchCandidates(
                    browserPackages = installedHandlers,
                    customTabsPackageResolver = { candidates ->
                        // Resolver must never receive excluded companion apps or self package.
                        assertFalse(candidates.contains("com.soundcloud.android"))
                        assertFalse(candidates.contains("top.izuna.foliamajor.android"))
                        "com.android.chrome"
                    },
                    selfPackageName = "top.izuna.foliamajor.android",
                )
            },
            launchCustomTab = { pkg, url -> launchedCustomTabs.add(pkg to url) },
            launchBrowserActionView = { pkg, url -> launchedActionViews.add(pkg to url) },
        )

        assertTrue(result.launched)
        assertEquals(BrowserLaunchMode.CUSTOM_TABS, result.mode)
        assertEquals("com.android.chrome", result.browserPackage)
        assertNull(result.errorCode)
        assertEquals(1, launchedCustomTabs.size)
        assertEquals("com.android.chrome", launchedCustomTabs[0].first)
        assertTrue(launchedActionViews.isEmpty())
    }

    @Test
    fun fallsBackToPackageLockedActionViewWhenNoCustomTabsProviderExists() {
        val installedHandlers = listOf(
            "com.soundcloud.android",
            "org.mozilla.fenix",
        )
        val launchedCustomTabs = mutableListOf<Pair<String, String>>()
        val launchedActionViews = mutableListOf<Pair<String, String>>()

        val result = CustomTabsLauncher.openUrlWithDeps(
            rawUrl = "https://secure.soundcloud.com/authorize?client_id=abc",
            candidatesProvider = {
                BrowserPackageResolver.resolveLaunchCandidates(
                    browserPackages = installedHandlers,
                    customTabsPackageResolver = { null },
                    selfPackageName = "top.izuna.foliamajor.android",
                )
            },
            launchCustomTab = { pkg, url -> launchedCustomTabs.add(pkg to url) },
            launchBrowserActionView = { pkg, url -> launchedActionViews.add(pkg to url) },
        )

        assertTrue(result.launched)
        assertEquals(BrowserLaunchMode.BROWSER_ACTION_VIEW, result.mode)
        assertEquals("org.mozilla.fenix", result.browserPackage)
        assertNull(result.errorCode)
        assertTrue(launchedCustomTabs.isEmpty())
        assertEquals(1, launchedActionViews.size)
        assertEquals("org.mozilla.fenix", launchedActionViews[0].first)
    }

    @Test
    fun returnsNoBrowserAvailableWhenOnlySoundCloudOrSelfInstalled() {
        val installedHandlers = listOf(
            "com.soundcloud.android",
            "com.bandcamp.android",
            "top.izuna.foliamajor.android",
            "   ",
        )
        var anyLaunchInvoked = false
        val authUrl = "https://secure.soundcloud.com/authorize?client_id=abc&state=123"

        val candidates = BrowserPackageResolver.resolveLaunchCandidates(
            browserPackages = installedHandlers,
            customTabsPackageResolver = { "com.soundcloud.android" },
            selfPackageName = "top.izuna.foliamajor.android",
        )
        assertTrue("Non-browser and excluded apps must produce empty browser list", candidates.isEmpty())

        val result = CustomTabsLauncher.openUrlWithDeps(
            rawUrl = authUrl,
            candidatesProvider = { candidates },
            launchCustomTab = { _, _ -> anyLaunchInvoked = true },
            launchBrowserActionView = { _, _ -> anyLaunchInvoked = true },
        )

        assertFalse(result.launched)
        assertEquals(BrowserLaunchMode.NONE, result.mode)
        assertNull(result.browserPackage)
        assertEquals(BrowserLaunchResult.ERROR_NO_BROWSER_AVAILABLE, result.errorCode)
        assertEquals(authUrl, result.url)
        assertFalse("Must never launch bare ACTION_VIEW when no browser exists", anyLaunchInvoked)
    }

    @Test
    fun neverFallsBackToBareActionViewWhenCustomTabsAndPackageLockedViewThrow() {
        val attemptedPackages = mutableListOf<String>()
        val authUrl = "https://secure.soundcloud.com/authorize?client_id=abc&state=456"

        val result = CustomTabsLauncher.openUrlWithDeps(
            rawUrl = authUrl,
            candidatesProvider = {
                BrowserPackageResolver.resolveLaunchCandidates(
                    browserPackages = listOf("com.android.chrome"),
                    customTabsPackageResolver = { "com.android.chrome" },
                    selfPackageName = "top.izuna.foliamajor.android",
                )
            },
            launchCustomTab = { pkg, _ ->
                attemptedPackages.add("ct:$pkg")
                throw SecurityException("Simulated Custom Tabs launch error")
            },
            launchBrowserActionView = { pkg, _ ->
                attemptedPackages.add("view:$pkg")
                throw IllegalStateException("Simulated browser activity unavailable")
            },
        )

        assertFalse(result.launched)
        assertEquals(BrowserLaunchMode.NONE, result.mode)
        assertNull(result.browserPackage)
        assertEquals(BrowserLaunchResult.ERROR_NO_BROWSER_AVAILABLE, result.errorCode)
        assertEquals(authUrl, result.url)
        // Both attempts were strictly package-locked to com.android.chrome; zero bare intents occurred.
        assertEquals(listOf("ct:com.android.chrome", "view:com.android.chrome"), attemptedPackages)
    }

    @Test
    fun externalSoundCloudSigninUrlIsPackageLockedAndIgnoresUntrustedCustomTabsReturn() {
        val launchedActionViews = mutableListOf<Pair<String, String>>()
        val signinUrl = "https://soundcloud.com/signin"

        val result = CustomTabsLauncher.openUrlWithDeps(
            rawUrl = signinUrl,
            candidatesProvider = {
                BrowserPackageResolver.resolveLaunchCandidates(
                    browserPackages = listOf("com.soundcloud.android", "com.sec.android.app.sbrowser"),
                    // Even if CustomTabsClient somehow returned an excluded/unlisted package, resolver rejects it.
                    customTabsPackageResolver = { "com.soundcloud.android" },
                    selfPackageName = "top.izuna.foliamajor.android",
                )
            },
            launchCustomTab = { _, _ -> throw AssertionError("Excluded package must not be launched as Custom Tab") },
            launchBrowserActionView = { pkg, url -> launchedActionViews.add(pkg to url) },
        )

        assertTrue(result.launched)
        assertEquals(BrowserLaunchMode.BROWSER_ACTION_VIEW, result.mode)
        assertEquals("com.sec.android.app.sbrowser", result.browserPackage)
        assertEquals(signinUrl, result.url)
        assertEquals(listOf("com.sec.android.app.sbrowser" to signinUrl), launchedActionViews)
    }

    @Test
    fun failedLaunchClearsPendingSessionAndPreservesPkceRetryFlow() {
        val secretStore = newSecretStore()
        val pendingStorage = MapStorage()
        var nowMs = 1_760_000_000_000L

        val tokenClient = OkHttpClient.Builder()
            .addInterceptor(Interceptor { chain ->
                Response.Builder()
                    .request(chain.request())
                    .protocol(Protocol.HTTP_1_1)
                    .code(200)
                    .message("OK")
                    .header("Content-Type", "application/json")
                    .body(
                        """{"access_token":"retry-ok-token-999","refresh_token":"retry-refresh-999","expires_in":3600}"""
                            .toResponseBody("application/json".toMediaType()),
                    )
                    .build()
            })
            .build()

        val manager = SoundCloudOAuthManager(
            config = testConfig(),
            secretStore = secretStore,
            pendingStorage = pendingStorage,
            httpClient = tokenClient,
            clock = { nowMs },
        )

        // 1. First attempt fails because no real browser is installed -> pending PKCE session must be cleared.
        val firstAuthUrl = manager.beginAuthorization()
        assertTrue(manager.hasActivePendingSession())
        val firstResult = CustomTabsLauncher.openUrlWithDeps(
            rawUrl = firstAuthUrl,
            candidatesProvider = { emptyList() },
            launchCustomTab = { _, _ -> },
            launchBrowserActionView = { _, _ -> },
        )
        assertFalse(firstResult.launched)
        assertEquals(BrowserLaunchResult.ERROR_NO_BROWSER_AVAILABLE, firstResult.errorCode)
        assertEquals(firstAuthUrl, firstResult.url)
        manager.clearPendingSession()
        assertFalse("Pending session must be cleared after failed launch", manager.hasActivePendingSession())

        // 2. Subsequent retry creates a fresh PKCE session and completes token exchange cleanly.
        nowMs += 5_000L
        val retryAuthUrl = manager.beginAuthorization()
        assertTrue(manager.hasActivePendingSession())
        val retryState = extractQueryParam(retryAuthUrl, "state")
        assertNotNull(retryState)
        val callbackUrl = "${SoundCloudOAuthConfig.DEFAULT_REDIRECT_URI}?code=fresh_code_123&state=$retryState"
        val exchange = manager.completeAuthorizationFromUrl(callbackUrl)
        assertTrue("Retry PKCE exchange must succeed", exchange is SoundCloudOAuthExchangeResult.Success)
        assertEquals("oauth_token=retry-ok-token-999", secretStore.readCookie("soundcloud"))
        assertFalse(manager.hasActivePendingSession())
    }

    @Test
    fun failedLaunchPreservesPendingSessionForRecoveryCallbackWithinTtl() {
        val secretStore = newSecretStore()
        val pendingStorage = MapStorage()
        var nowMs = 1_760_000_000_000L

        val tokenClient = OkHttpClient.Builder()
            .addInterceptor(Interceptor { chain ->
                Response.Builder()
                    .request(chain.request())
                    .protocol(Protocol.HTTP_1_1)
                    .code(200)
                    .message("OK")
                    .header("Content-Type", "application/json")
                    .body(
                        """{"access_token":"recovered-token-456","refresh_token":"recovered-refresh-456","expires_in":3600}"""
                            .toResponseBody("application/json".toMediaType()),
                    )
                    .build()
            })
            .build()

        val manager = SoundCloudOAuthManager(
            config = testConfig(),
            secretStore = secretStore,
            pendingStorage = pendingStorage,
            httpClient = tokenClient,
            clock = { nowMs },
        )

        val launchResult = manager.launchAuthorizationDetailed(ContextWrapper(null)) { _, authorizeUrl ->
            BrowserLaunchResult(
                launched = false,
                mode = BrowserLaunchMode.NONE,
                browserPackage = null,
                errorCode = BrowserLaunchResult.ERROR_NO_BROWSER_AVAILABLE,
                url = authorizeUrl,
            )
        }

        assertFalse(launchResult.launched)
        assertEquals(BrowserLaunchResult.ERROR_NO_BROWSER_AVAILABLE, launchResult.errorCode)
        assertTrue("Recovery URL must be returned", launchResult.url.isNotBlank())
        assertTrue(
            "Pending PKCE session must be preserved when returning copyable recoveryUrl",
            manager.hasActivePendingSession(),
        )

        // User copies the recovery URL, authorizes in another browser, and returns within 10-minute TTL.
        nowMs += 30_000L
        val recoveredState = extractQueryParam(launchResult.url, "state")
        assertNotNull(recoveredState)
        val callbackUrl = "${SoundCloudOAuthConfig.DEFAULT_REDIRECT_URI}?code=recovered_code_456&state=$recoveredState"
        val exchange = manager.completeAuthorizationFromUrl(callbackUrl)

        assertTrue("Recovery callback exchange must succeed instead of missing-session", exchange is SoundCloudOAuthExchangeResult.Success)
        assertEquals("oauth_token=recovered-token-456", secretStore.readCookie("soundcloud"))
        assertFalse(manager.hasActivePendingSession())
    }

    @Test
    fun subsequentBeginAuthorizationOverwritesPreservedRecoverySession() {
        val secretStore = newSecretStore()
        val pendingStorage = MapStorage()
        var nowMs = 1_760_000_000_000L

        val tokenClient = OkHttpClient.Builder()
            .addInterceptor(Interceptor { chain ->
                Response.Builder()
                    .request(chain.request())
                    .protocol(Protocol.HTTP_1_1)
                    .code(200)
                    .message("OK")
                    .header("Content-Type", "application/json")
                    .body(
                        """{"access_token":"overwrite-token-789","refresh_token":"overwrite-refresh-789","expires_in":3600}"""
                            .toResponseBody("application/json".toMediaType()),
                    )
                    .build()
            })
            .build()

        val manager = SoundCloudOAuthManager(
            config = testConfig(),
            secretStore = secretStore,
            pendingStorage = pendingStorage,
            httpClient = tokenClient,
            clock = { nowMs },
        )

        val firstLaunch = manager.launchAuthorizationDetailed(ContextWrapper(null)) { _, authorizeUrl ->
            BrowserLaunchResult(
                launched = false,
                mode = BrowserLaunchMode.NONE,
                browserPackage = null,
                errorCode = BrowserLaunchResult.ERROR_NO_BROWSER_AVAILABLE,
                url = authorizeUrl,
            )
        }
        assertTrue(manager.hasActivePendingSession())
        val firstState = extractQueryParam(firstLaunch.url, "state")
        assertNotNull(firstState)

        // User fixes default browser and retries without manually clearing the preserved session.
        nowMs += 5_000L
        val secondAuthUrl = manager.beginAuthorization()
        assertTrue(manager.hasActivePendingSession())
        val secondState = extractQueryParam(secondAuthUrl, "state")
        assertNotNull(secondState)
        assertFalse("Retry must generate a fresh state", firstState == secondState)

        val callbackUrl = "${SoundCloudOAuthConfig.DEFAULT_REDIRECT_URI}?code=fresh_retry_code&state=$secondState"
        val exchange = manager.completeAuthorizationFromUrl(callbackUrl)
        assertTrue("Overwritten PKCE session must complete cleanly", exchange is SoundCloudOAuthExchangeResult.Success)
        assertEquals("oauth_token=overwrite-token-789", secretStore.readCookie("soundcloud"))
        assertFalse(manager.hasActivePendingSession())
    }

    @Test
    fun unconfiguredSoundCloudOAuthReturnsExplicitNotConfiguredRouteInsteadOfSilentWebViewFallback() {
        assertEquals(
            SoundCloudWebLoginRoute.OAUTH_NOT_CONFIGURED,
            SoundCloudOAuthManager.resolveWebLoginRoute(
                sourceId = "soundcloud",
                hasSafeInitialUrl = false,
                preferEmbeddedWebView = false,
                isOAuthConfigured = false,
            ),
        )
        assertEquals(
            SoundCloudWebLoginRoute.OAUTH_CUSTOM_TABS,
            SoundCloudOAuthManager.resolveWebLoginRoute(
                sourceId = "soundcloud",
                hasSafeInitialUrl = false,
                preferEmbeddedWebView = false,
                isOAuthConfigured = true,
            ),
        )
        assertEquals(
            SoundCloudWebLoginRoute.EMBEDDED_WEBVIEW,
            SoundCloudOAuthManager.resolveWebLoginRoute(
                sourceId = "soundcloud",
                hasSafeInitialUrl = false,
                preferEmbeddedWebView = true,
                isOAuthConfigured = false,
            ),
        )
        assertEquals(
            SoundCloudWebLoginRoute.EMBEDDED_WEBVIEW,
            SoundCloudOAuthManager.resolveWebLoginRoute(
                sourceId = "soundcloud",
                hasSafeInitialUrl = true,
                preferEmbeddedWebView = false,
                isOAuthConfigured = false,
            ),
        )
        assertEquals(
            SoundCloudWebLoginRoute.EMBEDDED_WEBVIEW,
            SoundCloudOAuthManager.resolveWebLoginRoute(
                sourceId = "bandcamp",
                hasSafeInitialUrl = false,
                preferEmbeddedWebView = false,
                isOAuthConfigured = false,
            ),
        )
    }

    private fun extractQueryParam(url: String, key: String): String? {
        val rawQuery = URI(url).rawQuery ?: return null
        for (pair in rawQuery.split('&')) {
            val idx = pair.indexOf('=')
            val k = URLDecoder.decode(if (idx >= 0) pair.substring(0, idx) else pair, "UTF-8")
            if (k == key) {
                return URLDecoder.decode(if (idx >= 0) pair.substring(idx + 1) else "", "UTF-8")
            }
        }
        return null
    }
}
