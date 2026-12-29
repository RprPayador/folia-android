package top.izuna.foliamajor.android.source

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.util.Log
import androidx.browser.customtabs.CustomTabColorSchemeParams
import androidx.browser.customtabs.CustomTabsClient
import androidx.browser.customtabs.CustomTabsIntent
import okhttp3.FormBody
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject
import top.izuna.foliamajor.android.Base64Compat
import top.izuna.foliamajor.android.DEFAULT_SDK_INT_PROVIDER
import top.izuna.foliamajor.android.FoliaHttpClients
import top.izuna.foliamajor.android.SdkIntProvider
import top.izuna.foliamajor.android.isAtLeastSdk
import top.izuna.foliamajor.android.ai.KeyValueStorage
import top.izuna.foliamajor.android.ai.SharedPrefsKeyValueStorage
import java.net.URI
import java.net.URLDecoder
import java.net.URLEncoder
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Locale
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

enum class BrowserLaunchMode(val wireValue: String) {
    CUSTOM_TABS("custom_tabs"),
    BROWSER_ACTION_VIEW("browser_action_view"),
    NONE("none"),
}

enum class SoundCloudWebLoginRoute {
    OAUTH_CUSTOM_TABS,
    OAUTH_NOT_CONFIGURED,
    EMBEDDED_WEBVIEW,
}

data class BrowserTarget(
    val packageName: String,
    val supportsCustomTabs: Boolean,
)

data class BrowserLaunchResult(
    val launched: Boolean,
    val mode: BrowserLaunchMode,
    val browserPackage: String? = null,
    val errorCode: String? = null,
    val url: String = "",
) {
    companion object {
        const val ERROR_INVALID_URL = "invalid_url"
        const val ERROR_NO_BROWSER_AVAILABLE = "no_browser_available"
        const val ERROR_LAUNCH_FAILED = "browser_launch_failed"
        const val ERROR_NOT_CONFIGURED = "not_configured"
    }
}

/**
 * Resolves real installed Android browser packages capable of handling generic `https://` URLs,
 * explicitly excluding official streaming apps (such as `com.soundcloud.android`) and the host app
 * itself so verified Android App Links can never hijack OAuth or external browser sign-in flows.
 */
object BrowserPackageResolver {
    private const val TAG = "FoliaSoundCloudOAuth"
    private const val PROBE_HTTPS_URL = "https://example.com"
    private val DEFAULT_WARNING_LOGGER: (String) -> Unit = { msg -> Log.w(TAG, msg) }

    val DEFAULT_EXCLUDED_PACKAGES: Set<String> = setOf(
        "com.soundcloud.android",
        "com.bandcamp.android",
    )

    /**
     * Queries Android's [PackageManager] for real `https://` + `CATEGORY_BROWSABLE` browser packages.
     */
    fun queryInstalledBrowserPackages(
        context: Context,
        sdkIntProvider: SdkIntProvider = DEFAULT_SDK_INT_PROVIDER,
        warningLogger: (String) -> Unit = DEFAULT_WARNING_LOGGER,
    ): List<String> {
        val pm = context.packageManager ?: return emptyList()
        val probeIntent = Intent(Intent.ACTION_VIEW, Uri.parse(PROBE_HTTPS_URL)).apply {
            addCategory(Intent.CATEGORY_BROWSABLE)
        }
        return queryInstalledBrowserPackagesWithResolver(
            selfPackageName = context.packageName,
            queryActivities = {
                if (isAtLeastSdk(Build.VERSION_CODES.TIRAMISU, sdkIntProvider)) {
                    pm.queryIntentActivities(
                        probeIntent,
                        PackageManager.ResolveInfoFlags.of(PackageManager.MATCH_ALL.toLong()),
                    )
                } else {
                    @Suppress("DEPRECATION")
                    pm.queryIntentActivities(probeIntent, PackageManager.MATCH_ALL)
                }
            },
            warningLogger = warningLogger,
        )
    }

    internal fun queryInstalledBrowserPackagesWithResolver(
        selfPackageName: String?,
        queryActivities: () -> List<android.content.pm.ResolveInfo>,
        warningLogger: (String) -> Unit = DEFAULT_WARNING_LOGGER,
    ): List<String> {
        val resolved = try {
            queryActivities()
        } catch (err: Exception) {
            warningLogger("[SoundCloudOAuth] queryInstalledBrowserPackages failed: ${err.javaClass.simpleName}")
            emptyList()
        }
        val rawPackages = resolved.mapNotNull { info ->
            val activityInfo = info.activityInfo ?: return@mapNotNull null
            if (!activityInfo.enabled || !activityInfo.exported) return@mapNotNull null
            activityInfo.packageName?.trim()?.takeIf { it.isNotEmpty() }
        }
        return filterBrowserPackages(
            rawPackages = rawPackages,
            excludedPackages = DEFAULT_EXCLUDED_PACKAGES,
            selfPackageName = selfPackageName,
        )
    }

    /**
     * Filters candidate package names, removing blank entries, explicitly excluded companion apps,
     * and the host app itself while preserving discovery order.
     */
    fun filterBrowserPackages(
        rawPackages: Collection<String>,
        excludedPackages: Set<String> = DEFAULT_EXCLUDED_PACKAGES,
        selfPackageName: String? = null,
    ): List<String> {
        val normalizedExcluded = excludedPackages
            .map { it.trim().lowercase(Locale.US) }
            .filter { it.isNotEmpty() }
            .toHashSet()
        selfPackageName?.trim()?.lowercase(Locale.US)?.takeIf { it.isNotEmpty() }?.let {
            normalizedExcluded.add(it)
        }
        val seen = LinkedHashSet<String>()
        val result = ArrayList<String>()
        for (raw in rawPackages) {
            val pkg = raw.trim()
            if (pkg.isEmpty()) continue
            val lower = pkg.lowercase(Locale.US)
            if (normalizedExcluded.contains(lower)) continue
            if (seen.add(lower)) {
                result.add(pkg)
            }
        }
        return result
    }

    /**
     * Builds an ordered list of package-locked browser launch targets:
     * 1. Preferred real browser supporting Custom Tabs (when available)
     * 2. Package-locked `ACTION_VIEW` fallback for that browser and any remaining real browsers
     * Never returns excluded apps or an unpackaged target.
     */
    fun resolveLaunchCandidates(
        browserPackages: Collection<String>,
        customTabsPackageResolver: (List<String>) -> String?,
        excludedPackages: Set<String> = DEFAULT_EXCLUDED_PACKAGES,
        selfPackageName: String? = null,
        warningLogger: (String) -> Unit = DEFAULT_WARNING_LOGGER,
    ): List<BrowserTarget> {
        val filtered = filterBrowserPackages(
            rawPackages = browserPackages,
            excludedPackages = excludedPackages,
            selfPackageName = selfPackageName,
        )
        if (filtered.isEmpty()) return emptyList()

        val allowedLower = filtered.associateBy { it.lowercase(Locale.US) }
        val rawCustomTabsPkg = try {
            customTabsPackageResolver(filtered)?.trim()?.takeIf { it.isNotEmpty() }
        } catch (err: Exception) {
            warningLogger("[SoundCloudOAuth] resolveLaunchCandidates customTabs resolver failed: ${err.javaClass.simpleName}")
            null
        }
        val matchedCustomTabsPkg = rawCustomTabsPkg?.let { allowedLower[it.lowercase(Locale.US)] }

        val targets = ArrayList<BrowserTarget>(filtered.size + 1)
        if (matchedCustomTabsPkg != null) {
            targets.add(BrowserTarget(packageName = matchedCustomTabsPkg, supportsCustomTabs = true))
            targets.add(BrowserTarget(packageName = matchedCustomTabsPkg, supportsCustomTabs = false))
            for (pkg in filtered) {
                if (!pkg.equals(matchedCustomTabsPkg, ignoreCase = true)) {
                    targets.add(BrowserTarget(packageName = pkg, supportsCustomTabs = false))
                }
            }
        } else {
            for (pkg in filtered) {
                targets.add(BrowserTarget(packageName = pkg, supportsCustomTabs = false))
            }
        }
        return targets
    }

    /** Resolves ordered real-browser launch targets from the device's [PackageManager] and Custom Tabs providers. */
    fun resolveLaunchCandidates(
        context: Context,
        sdkIntProvider: SdkIntProvider = DEFAULT_SDK_INT_PROVIDER,
        warningLogger: (String) -> Unit = DEFAULT_WARNING_LOGGER,
    ): List<BrowserTarget> {
        val installedBrowsers = queryInstalledBrowserPackages(context, sdkIntProvider, warningLogger)
        return resolveLaunchCandidates(
            browserPackages = installedBrowsers,
            customTabsPackageResolver = { candidates ->
                CustomTabsClient.getPackageName(context, candidates, true)
            },
            excludedPackages = DEFAULT_EXCLUDED_PACKAGES,
            selfPackageName = context.packageName,
            warningLogger = warningLogger,
        )
    }
}

/**
 * Launches HTTPS URLs exclusively through package-locked real browsers (preferring Chrome Custom Tabs,
 * falling back to package-locked `Intent.ACTION_VIEW` on a verified real browser).
 * Never emits an unpackaged bare `ACTION_VIEW` Intent that could be hijacked by verified App Links.
 */
object CustomTabsLauncher {
    private const val TAG = "FoliaSoundCloudOAuth"
    private const val TOOLBAR_COLOR_HEX = "#14141a"
    private val DEFAULT_WARNING_LOGGER: (String) -> Unit = { msg -> Log.w(TAG, msg) }

    fun openUrl(context: Context, rawUrl: String): Boolean = openUrlDetailed(context, rawUrl).launched

    fun openUrlDetailed(context: Context, rawUrl: String): BrowserLaunchResult {
        val clean = rawUrl.trim()
        if (!isValidHttpsUrl(clean)) {
            return BrowserLaunchResult(
                launched = false,
                mode = BrowserLaunchMode.NONE,
                browserPackage = null,
                errorCode = BrowserLaunchResult.ERROR_INVALID_URL,
                url = clean,
            )
        }
        val uri = try {
            Uri.parse(clean)
        } catch (_: Exception) {
            return BrowserLaunchResult(
                launched = false,
                mode = BrowserLaunchMode.NONE,
                browserPackage = null,
                errorCode = BrowserLaunchResult.ERROR_INVALID_URL,
                url = clean,
            )
        }
        return openUrlWithDeps(
            rawUrl = clean,
            candidatesProvider = { BrowserPackageResolver.resolveLaunchCandidates(context) },
            launchCustomTab = { browserPackage, _ ->
                val colorParams = CustomTabColorSchemeParams.Builder()
                    .setToolbarColor(Color.parseColor(TOOLBAR_COLOR_HEX))
                    .build()
                val customTabsIntent = CustomTabsIntent.Builder()
                    .setDefaultColorSchemeParams(colorParams)
                    .setShowTitle(true)
                    .setUrlBarHidingEnabled(false)
                    .build()
                customTabsIntent.intent.setPackage(browserPackage)
                if (context !is Activity) {
                    customTabsIntent.intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                }
                customTabsIntent.launchUrl(context, uri)
            },
            launchBrowserActionView = { browserPackage, _ ->
                val browserIntent = Intent(Intent.ACTION_VIEW, uri).apply {
                    addCategory(Intent.CATEGORY_BROWSABLE)
                    setPackage(browserPackage)
                    if (context !is Activity) {
                        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                    }
                }
                context.startActivity(browserIntent)
            },
        )
    }

    /**
     * Testable package-locked browser launcher core.
     * Guarantees every launch attempt targets an explicit real-browser package and never falls back to a bare intent.
     */
    internal fun openUrlWithDeps(
        rawUrl: String,
        candidatesProvider: () -> List<BrowserTarget>,
        launchCustomTab: (browserPackage: String, cleanUrl: String) -> Unit,
        launchBrowserActionView: (browserPackage: String, cleanUrl: String) -> Unit,
        warningLogger: (String) -> Unit = DEFAULT_WARNING_LOGGER,
    ): BrowserLaunchResult {
        val clean = rawUrl.trim()
        if (!isValidHttpsUrl(clean)) {
            return BrowserLaunchResult(
                launched = false,
                mode = BrowserLaunchMode.NONE,
                browserPackage = null,
                errorCode = BrowserLaunchResult.ERROR_INVALID_URL,
                url = clean,
            )
        }
        val candidates = candidatesProvider()
        if (candidates.isEmpty()) {
            return BrowserLaunchResult(
                launched = false,
                mode = BrowserLaunchMode.NONE,
                browserPackage = null,
                errorCode = BrowserLaunchResult.ERROR_NO_BROWSER_AVAILABLE,
                url = clean,
            )
        }
        for (target in candidates) {
            val pkg = target.packageName.trim()
            if (pkg.isEmpty()) continue
            val launched = try {
                if (target.supportsCustomTabs) {
                    launchCustomTab(pkg, clean)
                } else {
                    launchBrowserActionView(pkg, clean)
                }
                true
            } catch (err: Exception) {
                val modeLabel = if (target.supportsCustomTabs) "custom_tabs" else "browser_action_view"
                warningLogger("[SoundCloudOAuth] Browser launch failed (mode=$modeLabel, package=$pkg): ${err.javaClass.simpleName}")
                false
            }
            if (launched) {
                return BrowserLaunchResult(
                    launched = true,
                    mode = if (target.supportsCustomTabs) {
                        BrowserLaunchMode.CUSTOM_TABS
                    } else {
                        BrowserLaunchMode.BROWSER_ACTION_VIEW
                    },
                    browserPackage = pkg,
                    errorCode = null,
                    url = clean,
                )
            }
        }
        return BrowserLaunchResult(
            launched = false,
            mode = BrowserLaunchMode.NONE,
            browserPackage = null,
            errorCode = BrowserLaunchResult.ERROR_NO_BROWSER_AVAILABLE,
            url = clean,
        )
    }

    internal fun isValidHttpsUrl(rawUrl: String): Boolean {
        val clean = rawUrl.trim()
        if (!clean.startsWith("https://", ignoreCase = true)) return false
        return try {
            val parsed = URI(clean)
            parsed.scheme.equals("https", ignoreCase = true) && !parsed.host.isNullOrBlank()
        } catch (_: Exception) {
            false
        }
    }
}

data class SoundCloudOAuthConfig(
    val clientId: String,
    val clientSecret: String,
    val redirectUri: String = DEFAULT_REDIRECT_URI,
) {
    fun isConfigured(): Boolean {
        val cid = clientId.trim()
        val redir = redirectUri.trim()
        if (cid.isEmpty() || redir.isEmpty()) return false
        val parsed = try {
            URI(redir)
        } catch (_: Exception) {
            return false
        }
        val scheme = parsed.scheme?.lowercase(Locale.US).orEmpty()
        return scheme.isNotEmpty() && !parsed.host.isNullOrBlank()
    }

    companion object {
        const val DEFAULT_REDIRECT_URI = "folia://auth/soundcloud/callback"
    }
}

data class SoundCloudOAuthPendingSession(
    val state: String,
    val codeVerifier: String,
    val redirectUri: String,
    val createdAtMs: Long,
)

data class SoundCloudOAuthCallbackParams(
    val code: String?,
    val state: String?,
    val error: String?,
    val errorDescription: String?,
)

sealed class SoundCloudOAuthExchangeResult {
    data class Success(
        val expiresAtMs: Long?,
        val hasRefreshToken: Boolean,
    ) : SoundCloudOAuthExchangeResult()

    data class Failure(
        val code: String,
        val message: String,
    ) : SoundCloudOAuthExchangeResult()
}

/**
 * RFC 8252 + OAuth 2.1 (PKCE S256) manager for SoundCloud login on Android via Chrome Custom Tabs.
 *
 * When a registered SoundCloud OAuth client (`client_id`, `client_secret`, `redirect_uri`) is configured
 * at build time, authorization runs in Chrome Custom Tabs so Google / Apple / SoundCloud sign-in is never
 * blocked by embedded WebView restrictions, redirects back into Folia via `folia://auth/soundcloud/callback`,
 * exchanges the authorization code for an access/refresh token pair, and stores tokens strictly encrypted in
 * [AndroidSourceSecretStore]. Refresh tokens are single-use and rotated atomically under a lock.
 */
class SoundCloudOAuthManager(
    val config: SoundCloudOAuthConfig,
    private val secretStore: AndroidSourceSecretStore,
    private val pendingStorage: KeyValueStorage,
    private val httpClient: OkHttpClient = defaultHttpClient(),
    private val clock: () -> Long = { System.currentTimeMillis() },
    private val requestTag: Any? = null,
    private val onAuthCleared: (() -> Unit)? = null,
) {
    private val pendingSessionLock = Any()
    private val refreshGateLock = Any()
    private var credentialGeneration: Long = 0L
    private var inFlightRefresh: InFlightRefresh? = null
    internal var warningLogger: (String) -> Unit = { msg -> Log.w(TAG, msg) }
    internal var onRefreshFollowerAttached: (() -> Unit)? = null

    private class InFlightRefresh {
        val latch = CountDownLatch(1)

        @Volatile
        var outcome: AuthCookieResolution = AuthCookieResolution(cookie = null, refreshed = false)

        fun complete(result: AuthCookieResolution) {
            outcome = result
            latch.countDown()
        }

        fun await(): AuthCookieResolution {
            latch.await()
            return outcome
        }
    }

    fun isConfigured(): Boolean = config.isConfigured()

    fun isCallbackUri(uri: Uri?): Boolean = isCallbackUrl(uri?.toString(), config.redirectUri)

    /** Creates and persists a fresh PKCE S256 + CSRF state session and returns the SoundCloud authorize URL. */
    fun beginAuthorization(): String {
        require(isConfigured()) { "SoundCloud OAuth client is not configured" }
        val verifier = generateCodeVerifier()
        val challenge = computeCodeChallenge(verifier)
        val state = generateState()
        val session = SoundCloudOAuthPendingSession(
            state = state,
            codeVerifier = verifier,
            redirectUri = config.redirectUri.trim(),
            createdAtMs = clock(),
        )
        savePendingSession(session)
        return buildAuthorizeUrl(
            clientId = config.clientId.trim(),
            redirectUri = session.redirectUri,
            codeChallenge = challenge,
            state = state,
        )
    }

    /** Launches the SoundCloud OAuth authorize page in a package-locked real browser / Custom Tabs. */
    fun launchAuthorization(context: Context): Boolean = launchAuthorizationDetailed(context).launched

    /**
     * Launches the SoundCloud OAuth authorize page via a package-locked real browser and returns a
     * structured [BrowserLaunchResult]. When launching fails but a copyable authorization URL is
     * returned, the pending PKCE session is preserved within its [PENDING_SESSION_TTL_MS] window so
     * manual browser recovery can complete the callback; subsequent [beginAuthorization] calls
     * cleanly overwrite any prior session.
     */
    fun launchAuthorizationDetailed(
        context: Context,
        launcher: (Context, String) -> BrowserLaunchResult = CustomTabsLauncher::openUrlDetailed,
    ): BrowserLaunchResult {
        if (!isConfigured()) {
            return BrowserLaunchResult(
                launched = false,
                mode = BrowserLaunchMode.NONE,
                browserPackage = null,
                errorCode = BrowserLaunchResult.ERROR_NOT_CONFIGURED,
                url = "",
            )
        }
        val authorizeUrl = beginAuthorization()
        val result = launcher(context, authorizeUrl)
        val recoveryUrl = result.url.ifBlank { authorizeUrl }
        if (!result.launched && recoveryUrl.isBlank()) {
            clearPendingSession()
        }
        return if (result.url.isBlank()) result.copy(url = recoveryUrl) else result
    }

    /** True when an in-flight OAuth PKCE session exists and has not expired. */
    fun hasActivePendingSession(): Boolean = readValidPendingSession() != null

    fun clearPendingSession() {
        synchronized(pendingSessionLock) {
            pendingStorage.remove(PENDING_SESSION_KEY)
        }
    }

    /**
     * Advances the credential generation and detaches any in-flight token refresh so stale
     * refresh responses cannot overwrite subsequent logout, manual cookie save, or account switch.
     */
    fun invalidateInFlightRefresh() {
        synchronized(refreshGateLock) {
            credentialGeneration += 1L
            inFlightRefresh = null
        }
    }

    internal fun currentCredentialGenerationForTest(): Long =
        synchronized(refreshGateLock) { credentialGeneration }

    /**
     * Validates an incoming OAuth redirect URL against the pending PKCE session and exchanges
     * the authorization code at `https://secure.soundcloud.com/oauth/token`.
     * Must be called off the main thread.
     */
    fun completeAuthorizationFromUrl(rawCallbackUrl: String): SoundCloudOAuthExchangeResult {
        if (!isConfigured()) {
            return SoundCloudOAuthExchangeResult.Failure("not-configured", "SoundCloud OAuth client is not configured")
        }
        if (!isCallbackUrl(rawCallbackUrl, config.redirectUri)) {
            return SoundCloudOAuthExchangeResult.Failure("invalid-callback", "Callback URL does not match redirect_uri")
        }
        val params = parseCallbackUrl(rawCallbackUrl)
        val pending = synchronized(pendingSessionLock) {
            val activeSession = readValidPendingSession()
                ?: return SoundCloudOAuthExchangeResult.Failure(
                    "missing-session",
                    "OAuth login session expired or not found",
                )
            val incomingState = params.state?.trim().orEmpty()
            if (incomingState.isEmpty() || !MessageDigest.isEqual(
                    incomingState.toByteArray(Charsets.UTF_8),
                    activeSession.state.toByteArray(Charsets.UTF_8),
                )
            ) {
                return SoundCloudOAuthExchangeResult.Failure("state-mismatch", "OAuth state mismatch")
            }
            pendingStorage.remove(PENDING_SESSION_KEY)
            activeSession
        }

        if (!params.error.isNullOrBlank()) {
            val cleanCode = params.error.trim()
            val cleanMsg = params.errorDescription?.trim().orEmpty().ifEmpty { cleanCode }
            return SoundCloudOAuthExchangeResult.Failure(cleanCode, cleanMsg)
        }
        val code = params.code?.trim().orEmpty()
        if (code.isEmpty()) {
            return SoundCloudOAuthExchangeResult.Failure("missing-code", "OAuth callback missing authorization code")
        }

        val form = FormBody.Builder()
            .add("grant_type", "authorization_code")
            .add("client_id", config.clientId.trim())
            .apply {
                val secret = config.clientSecret.trim()
                if (secret.isNotEmpty()) {
                    add("client_secret", secret)
                }
            }
            .add("redirect_uri", pending.redirectUri)
            .add("code", code)
            .add("code_verifier", pending.codeVerifier)
            .build()

        val request = Request.Builder()
            .url(TOKEN_ENDPOINT)
            .header("Accept", "application/json; charset=utf-8")
            .post(form)
            .apply { if (requestTag != null) tag(requestTag) }
            .build()

        val parsed = try {
            httpClient.newCall(request).execute().use { response ->
                val rawBody = response.body?.string().orEmpty()
                if (!response.isSuccessful) {
                    warningLogger("[SoundCloudOAuth] Token exchange failed with HTTP ${response.code}")
                    return SoundCloudOAuthExchangeResult.Failure(
                        code = "http-${response.code}",
                        message = "SoundCloud token exchange failed (${response.code})",
                    )
                }
                parseTokenResponse(rawBody, clock(), warningLogger)
                    ?: return SoundCloudOAuthExchangeResult.Failure(
                        code = "invalid-token-response",
                        message = "SoundCloud token endpoint returned an invalid payload",
                    )
            }
        } catch (err: Exception) {
            warningLogger("[SoundCloudOAuth] Token exchange network error: ${err.javaClass.simpleName}")
            return SoundCloudOAuthExchangeResult.Failure("network", "SoundCloud token exchange network error")
        }

        return try {
            synchronized(refreshGateLock) {
                credentialGeneration += 1L
                inFlightRefresh = null
                persistTokens(parsed.accessToken, parsed.refreshToken, parsed.expiresAtMs)
            }
            SoundCloudOAuthExchangeResult.Success(
                expiresAtMs = parsed.expiresAtMs,
                hasRefreshToken = !parsed.refreshToken.isNullOrBlank(),
            )
        } catch (err: Exception) {
            warningLogger("[SoundCloudOAuth] Token exchange storage error: ${err.javaClass.simpleName}")
            SoundCloudOAuthExchangeResult.Failure(
                code = "storage-error",
                message = "Failed to save SoundCloud credentials securely",
            )
        }
    }

    /**
     * Refreshes the SoundCloud OAuth access token when near expiry (`failedToken == null`) or after
     * an HTTP 401 (`failedToken != null`). Uses an unlocked expiry fast path and single-flight
     * leader-follower coordination to protect single-use refresh token rotation without blocking
     * unrelated OAuth session methods.
     */
    fun refreshTokenIfNeeded(failedToken: String? = null): Boolean =
        refreshAndGetCookie(failedToken).refreshed

    /**
     * Resolves the active SoundCloud cookie, refreshing the OAuth access token if needed via a
     * single-flight leader-follower gate. Steady-state requests with a non-expiring token return
     * immediately on an unlocked fast path without acquiring any refresh lock.
     */
    fun refreshAndGetCookie(failedToken: String? = null): AuthCookieResolution {
        val initialCookie = secretStore.readCookie(SOURCE_ID)
        if (!isConfigured()) {
            return AuthCookieResolution(cookie = initialCookie, refreshed = false)
        }
        val initialMeta = secretStore.readOAuthMetadata(SOURCE_ID)
            ?: return AuthCookieResolution(cookie = initialCookie, refreshed = false)
        if (initialMeta.refreshToken?.trim().orEmpty().isEmpty()) {
            return AuthCookieResolution(cookie = initialCookie, refreshed = false)
        }

        val initialToken = AndroidSourceHttpProxy.extractAuthToken(initialCookie, "oauth_token")
        if (!failedToken.isNullOrBlank() && !initialToken.isNullOrBlank() && initialToken != failedToken) {
            return AuthCookieResolution(cookie = initialCookie, refreshed = true)
        }
        if (failedToken.isNullOrBlank()) {
            val expiresAt = initialMeta.expiresAtMs
                ?: return AuthCookieResolution(cookie = initialCookie, refreshed = false)
            if (expiresAt - clock() > REFRESH_SKEW_MS) {
                return AuthCookieResolution(cookie = initialCookie, refreshed = false)
            }
        }

        var followerFlight: InFlightRefresh? = null
        var leaderFlight: InFlightRefresh? = null
        var refreshTokenToUse = ""
        var startGeneration = 0L

        synchronized(refreshGateLock) {
            val existing = inFlightRefresh
            if (existing != null) {
                followerFlight = existing
                onRefreshFollowerAttached?.invoke()
            } else {
                val latestCookie = secretStore.readCookie(SOURCE_ID)
                val latestMeta = secretStore.readOAuthMetadata(SOURCE_ID)
                val latestRefresh = latestMeta?.refreshToken?.trim().orEmpty()
                if (latestRefresh.isEmpty()) {
                    return AuthCookieResolution(cookie = latestCookie, refreshed = false)
                }
                val latestToken = AndroidSourceHttpProxy.extractAuthToken(latestCookie, "oauth_token")
                if (!failedToken.isNullOrBlank() && !latestToken.isNullOrBlank() && latestToken != failedToken) {
                    return AuthCookieResolution(cookie = latestCookie, refreshed = true)
                }
                if (failedToken.isNullOrBlank()) {
                    val latestExpiresAt = latestMeta?.expiresAtMs
                        ?: return AuthCookieResolution(cookie = latestCookie, refreshed = false)
                    if (latestExpiresAt - clock() > REFRESH_SKEW_MS) {
                        return AuthCookieResolution(cookie = latestCookie, refreshed = false)
                    }
                }
                val flight = InFlightRefresh()
                inFlightRefresh = flight
                leaderFlight = flight
                refreshTokenToUse = latestRefresh
                startGeneration = credentialGeneration
            }
        }

        followerFlight?.let { flight ->
            return try {
                flight.await()
            } catch (err: InterruptedException) {
                Thread.currentThread().interrupt()
                warningLogger("[SoundCloudOAuth] Token refresh wait interrupted: ${err.javaClass.simpleName}")
                AuthCookieResolution(cookie = secretStore.readCookie(SOURCE_ID), refreshed = false)
            }
        }

        val activeFlight = leaderFlight!!
        var outcome = AuthCookieResolution(cookie = secretStore.readCookie(SOURCE_ID), refreshed = false)
        var didClearAuth = false
        try {
            val form = FormBody.Builder()
                .add("grant_type", "refresh_token")
                .add("client_id", config.clientId.trim())
                .apply {
                    val secret = config.clientSecret.trim()
                    if (secret.isNotEmpty()) {
                        add("client_secret", secret)
                    }
                }
                .add("refresh_token", refreshTokenToUse)
                .build()

            val request = Request.Builder()
                .url(TOKEN_ENDPOINT)
                .header("Accept", "application/json; charset=utf-8")
                .post(form)
                .apply { if (requestTag != null) tag(requestTag) }
                .build()

            var shouldClearOnAuthFailure = false
            val parsedRefresh = try {
                httpClient.newCall(request).execute().use { response ->
                    val rawBody = response.body?.string().orEmpty()
                    if (!response.isSuccessful) {
                        warningLogger("[SoundCloudOAuth] Token refresh failed with HTTP ${response.code}")
                        if (response.code == 400 || response.code == 401) {
                            shouldClearOnAuthFailure = true
                        }
                        null
                    } else {
                        parseTokenResponse(rawBody, clock(), warningLogger)
                    }
                }
            } catch (err: Exception) {
                warningLogger("[SoundCloudOAuth] Token refresh network error: ${err.javaClass.simpleName}")
                null
            }

            outcome = when {
                shouldClearOnAuthFailure -> {
                    synchronized(refreshGateLock) {
                        val currentRefreshToken = secretStore.readOAuthMetadata(SOURCE_ID)?.refreshToken?.trim()
                        if (credentialGeneration == startGeneration && currentRefreshToken == refreshTokenToUse) {
                            secretStore.clearCookie(SOURCE_ID)
                            didClearAuth = true
                        }
                        AuthCookieResolution(cookie = secretStore.readCookie(SOURCE_ID), refreshed = false)
                    }
                }
                parsedRefresh == null -> {
                    AuthCookieResolution(cookie = secretStore.readCookie(SOURCE_ID), refreshed = false)
                }
                else -> {
                    try {
                        synchronized(refreshGateLock) {
                            val currentRefreshToken = secretStore.readOAuthMetadata(SOURCE_ID)?.refreshToken?.trim()
                            if (credentialGeneration == startGeneration && currentRefreshToken == refreshTokenToUse) {
                                persistTokens(
                                    parsedRefresh.accessToken,
                                    parsedRefresh.refreshToken ?: refreshTokenToUse,
                                    parsedRefresh.expiresAtMs,
                                )
                                AuthCookieResolution(cookie = "oauth_token=${parsedRefresh.accessToken}", refreshed = true)
                            } else {
                                AuthCookieResolution(cookie = secretStore.readCookie(SOURCE_ID), refreshed = false)
                            }
                        }
                    } catch (err: Exception) {
                        warningLogger("[SoundCloudOAuth] Token refresh storage error: ${err.javaClass.simpleName}")
                        AuthCookieResolution(cookie = secretStore.readCookie(SOURCE_ID), refreshed = false)
                    }
                }
            }
        } finally {
            synchronized(refreshGateLock) {
                if (inFlightRefresh === activeFlight) {
                    inFlightRefresh = null
                }
            }
            activeFlight.complete(outcome)
        }
        if (didClearAuth) {
            try {
                onAuthCleared?.invoke()
            } catch (err: Exception) {
                warningLogger("[SoundCloudOAuth] onAuthCleared callback failed: ${err.javaClass.simpleName}")
            }
        }
        return outcome
    }

    private fun persistTokens(accessToken: String, refreshToken: String?, expiresAtMs: Long?) {
        secretStore.saveCookieWithOAuthMetadata(
            sourceId = SOURCE_ID,
            rawCookie = "oauth_token=$accessToken",
            refreshToken = refreshToken,
            expiresAtMs = expiresAtMs,
        )
    }

    private fun savePendingSession(session: SoundCloudOAuthPendingSession) {
        val json = JSONObject().apply {
            put("state", session.state)
            put("codeVerifier", session.codeVerifier)
            put("redirectUri", session.redirectUri)
            put("createdAtMs", session.createdAtMs)
        }.toString()
        synchronized(pendingSessionLock) {
            pendingStorage.putString(PENDING_SESSION_KEY, json)
        }
    }

    private fun readValidPendingSession(): SoundCloudOAuthPendingSession? {
        synchronized(pendingSessionLock) {
            val raw = pendingStorage.getString(PENDING_SESSION_KEY) ?: return null
            return try {
                val json = JSONObject(raw)
                val state = json.optString("state", "").trim()
                val verifier = json.optString("codeVerifier", "").trim()
                val redirectUri = json.optString("redirectUri", "").trim()
                val createdAt = json.optLong("createdAtMs", 0L)
                if (state.isEmpty() || verifier.isEmpty() || redirectUri.isEmpty() || createdAt <= 0L) {
                    pendingStorage.remove(PENDING_SESSION_KEY)
                    return null
                }
                if (clock() - createdAt > PENDING_SESSION_TTL_MS) {
                    pendingStorage.remove(PENDING_SESSION_KEY)
                    return null
                }
                SoundCloudOAuthPendingSession(state, verifier, redirectUri, createdAt)
            } catch (err: Exception) {
                warningLogger("[SoundCloudOAuth] Pending PKCE session parse failed, clearing session: ${err.javaClass.simpleName}")
                pendingStorage.remove(PENDING_SESSION_KEY)
                null
            }
        }
    }

    private data class ParsedTokenPayload(
        val accessToken: String,
        val refreshToken: String?,
        val expiresAtMs: Long?,
    )

    companion object {
        private const val TAG = "FoliaSoundCloudOAuth"
        const val SOURCE_ID = "soundcloud"
        const val AUTHORIZE_ENDPOINT = "https://secure.soundcloud.com/authorize"
        const val TOKEN_ENDPOINT = "https://secure.soundcloud.com/oauth/token"
        private const val PENDING_PREFS_NAME = "folia_soundcloud_oauth_pending"
        private const val PENDING_SESSION_KEY = "pending_pkce_session"
        private const val PENDING_SESSION_TTL_MS = 10 * 60 * 1000L
        private const val REFRESH_SKEW_MS = 60 * 1000L

        fun create(
            context: Context,
            config: SoundCloudOAuthConfig,
            secretStore: AndroidSourceSecretStore,
            httpClient: OkHttpClient = defaultHttpClient(),
            requestTag: Any? = null,
            onAuthCleared: (() -> Unit)? = null,
        ): SoundCloudOAuthManager {
            val prefs = context.applicationContext.getSharedPreferences(PENDING_PREFS_NAME, Context.MODE_PRIVATE)
            return SoundCloudOAuthManager(
                config = config,
                secretStore = secretStore,
                pendingStorage = SharedPrefsKeyValueStorage(prefs),
                httpClient = httpClient,
                requestTag = requestTag,
                onAuthCleared = onAuthCleared,
            )
        }

        internal fun defaultHttpClient(): OkHttpClient = FoliaHttpClients.soundCloudOAuthClient()

        /** Generates a 43-char RFC 7636 PKCE `code_verifier` from 32 cryptographically random bytes. */
        fun generateCodeVerifier(): String {
            val bytes = ByteArray(32)
            SecureRandom().nextBytes(bytes)
            return Base64Compat.encodeUrlSafeToString(bytes, padding = false)
        }

        /** Computes the RFC 7636 S256 `code_challenge = BASE64URL-ENCODE(SHA256(ASCII(verifier)))`. */
        fun computeCodeChallenge(codeVerifier: String): String {
            val digest = MessageDigest.getInstance("SHA-256")
                .digest(codeVerifier.toByteArray(Charsets.US_ASCII))
            return Base64Compat.encodeUrlSafeToString(digest, padding = false)
        }

        /** Generates a cryptographically random CSRF `state` token. */
        fun generateState(): String {
            val bytes = ByteArray(24)
            SecureRandom().nextBytes(bytes)
            return Base64Compat.encodeUrlSafeToString(bytes, padding = false)
        }

        /** Builds the SoundCloud OAuth 2.1 + PKCE authorization URL. */
        fun buildAuthorizeUrl(
            clientId: String,
            redirectUri: String,
            codeChallenge: String,
            state: String,
        ): String {
            val params = linkedMapOf(
                "client_id" to clientId.trim(),
                "redirect_uri" to redirectUri.trim(),
                "response_type" to "code",
                "code_challenge" to codeChallenge.trim(),
                "code_challenge_method" to "S256",
                "state" to state.trim(),
                "display" to "popup",
            )
            val query = params.entries.joinToString("&") { (k, v) ->
                "${URLEncoder.encode(k, "UTF-8")}=${URLEncoder.encode(v, "UTF-8")}"
            }
            return "$AUTHORIZE_ENDPOINT?$query"
        }

        /** Verifies that `rawCallbackUrl` matches the registered `expectedRedirectUri` scheme, host, and path. */
        fun isCallbackUrl(rawCallbackUrl: String?, expectedRedirectUri: String): Boolean {
            val actual = try {
                URI(rawCallbackUrl?.trim().orEmpty())
            } catch (_: Exception) {
                return false
            }
            val expected = try {
                URI(expectedRedirectUri.trim())
            } catch (_: Exception) {
                return false
            }
            val actualScheme = actual.scheme?.lowercase(Locale.US).orEmpty()
            val expectedScheme = expected.scheme?.lowercase(Locale.US).orEmpty()
            val actualHost = actual.host?.lowercase(Locale.US).orEmpty()
            val expectedHost = expected.host?.lowercase(Locale.US).orEmpty()
            if (actualScheme.isEmpty() || actualScheme != expectedScheme) return false
            if (actualHost.isEmpty() || actualHost != expectedHost) return false
            val actualPath = actual.path.orEmpty().trimEnd('/')
            val expectedPath = expected.path.orEmpty().trimEnd('/')
            return actualPath == expectedPath
        }

        /** Extracts `code`, `state`, `error`, and `error_description` from an OAuth callback URL. */
        fun parseCallbackUrl(rawCallbackUrl: String): SoundCloudOAuthCallbackParams {
            val query = try {
                URI(rawCallbackUrl.trim()).rawQuery.orEmpty()
            } catch (_: Exception) {
                ""
            }
            val map = LinkedHashMap<String, String>()
            if (query.isNotEmpty()) {
                for (pair in query.split('&')) {
                    if (pair.isEmpty()) continue
                    val idx = pair.indexOf('=')
                    val rawKey = if (idx >= 0) pair.substring(0, idx) else pair
                    val rawVal = if (idx >= 0) pair.substring(idx + 1) else ""
                    val key = try {
                        URLDecoder.decode(rawKey, "UTF-8")
                    } catch (_: Exception) {
                        rawKey
                    }
                    val value = try {
                        URLDecoder.decode(rawVal, "UTF-8")
                    } catch (_: Exception) {
                        rawVal
                    }
                    if (key.isNotEmpty()) {
                        map[key] = value
                    }
                }
            }
            return SoundCloudOAuthCallbackParams(
                code = map["code"]?.trim()?.ifEmpty { null },
                state = map["state"]?.trim()?.ifEmpty { null },
                error = map["error"]?.trim()?.ifEmpty { null },
                errorDescription = map["error_description"]?.trim()?.ifEmpty { null },
            )
        }

        /**
         * Determines the native login route for `openSourceWebLogin`.
         * For SoundCloud primary login (no verification URL and no explicit WebView fallback),
         * returns `OAUTH_NOT_CONFIGURED` instead of silently falling back to embedded WebView when
         * `FOLIA_SOUNDCLOUD_OAUTH_CLIENT_ID` is absent.
         */
        fun resolveWebLoginRoute(
            sourceId: String,
            hasSafeInitialUrl: Boolean,
            preferEmbeddedWebView: Boolean,
            isOAuthConfigured: Boolean,
        ): SoundCloudWebLoginRoute {
            if (!sourceId.equals(SOURCE_ID, ignoreCase = true) || hasSafeInitialUrl || preferEmbeddedWebView) {
                return SoundCloudWebLoginRoute.EMBEDDED_WEBVIEW
            }
            return if (isOAuthConfigured) {
                SoundCloudWebLoginRoute.OAUTH_CUSTOM_TABS
            } else {
                SoundCloudWebLoginRoute.OAUTH_NOT_CONFIGURED
            }
        }

        private fun parseTokenResponse(
            rawJson: String,
            nowMs: Long,
            warningLogger: ((String) -> Unit)? = null,
        ): ParsedTokenPayload? {
            if (rawJson.isBlank()) return null
            return try {
                val json = JSONObject(rawJson)
                val accessToken = json.optString("access_token", "").trim()
                if (accessToken.length < 6) return null
                val refreshToken = json.optString("refresh_token", "").trim().ifEmpty { null }
                val expiresInSec = if (json.has("expires_in")) json.optLong("expires_in", 0L) else 0L
                val expiresAtMs = if (expiresInSec > 0L) nowMs + expiresInSec * 1000L else null
                ParsedTokenPayload(accessToken, refreshToken, expiresAtMs)
            } catch (err: Exception) {
                warningLogger?.invoke("[SoundCloudOAuth] Token response JSON parse failed: ${err.javaClass.simpleName}")
                null
            }
        }
    }
}
