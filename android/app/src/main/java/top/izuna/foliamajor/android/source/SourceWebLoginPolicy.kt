package top.izuna.foliamajor.android.source

// 音源 WebView 登录无状态策略、Cookie 清理协作者与 WebViewClient 决策函数。
import android.util.Log
import android.webkit.CookieManager
import java.net.URI
import java.net.URLDecoder
import java.util.Locale

data class DetectedVerificationLink(
    val sourceId: String,
    val url: String,
)

enum class LoginUrlAction {
    ALLOW_IN_WEBVIEW,
    BLOCK_CUSTOM_SCHEME,
    FALLBACK_HTTPS_URL,
}

data class LoginNavigationDecision(
    val action: LoginUrlAction,
    val fallbackUrl: String? = null,
    val isOAuthHost: Boolean = false,
)

data class DialogInsetPadding(
    val rootLeft: Int,
    val rootTop: Int,
    val rootRight: Int,
    val rootBottom: Int,
    val toolbarLeft: Int,
    val toolbarTop: Int,
    val toolbarRight: Int,
    val toolbarBottom: Int,
)

enum class LoginBackAction {
    POPUP_GO_BACK,
    CLOSE_POPUP,
    MAIN_GO_BACK,
    DISMISS_DIALOG,
}

enum class RenderProcessGoneTarget {
    POPUP,
    MAIN,
    STALE,
}

enum class RenderProcessGoneOutcome {
    DESTROY_POPUP_AND_NOTIFY,
    RECREATE_MAIN_WEBVIEW,
    FINISH_FAILED,
    IGNORE_STALE,
    CLEANUP_ONLY,
}

/** 可注入的 Cookie 存储适配器，避免清理策略直接硬编码依赖 Android CookieManager 单例。 */
interface LoginCookieStoreAdapter {
    fun getCookie(url: String): String?
    fun setCookie(url: String, value: String)
    fun flush()
}

/** 桥接 Android 系统 CookieManager 的默认实现。 */
object AndroidLoginCookieStoreAdapter : LoginCookieStoreAdapter {
    override fun getCookie(url: String): String? = CookieManager.getInstance().getCookie(url)

    override fun setCookie(url: String, value: String) {
        CookieManager.getInstance().setCookie(url, value)
    }

    override fun flush() {
        CookieManager.getInstance().flush()
    }
}

/** WebViewClient 导航拦截的结构化执行决策。 */
sealed class WebViewNavigationHandling {
    data class AllowAndCheckCookies(val targetUrl: String) : WebViewNavigationHandling()
    data class LoadFallbackUrl(val fallbackUrl: String) : WebViewNavigationHandling()
    data class BlockScheme(val scheme: String) : WebViewNavigationHandling()
}

/** Google OAuth 页面受限探测动作。 */
enum class GoogleOAuthCheckAction {
    NONE,
    SHOW_BLOCKED_BANNER,
    PROBE_AND_SCHEDULE_CHECK,
    SCHEDULE_CHECK_ONLY,
}

/** onPageFinished 回调对应的纯决策结果。 */
data class PageFinishedDecision(
    val updateContextualGuidance: Boolean,
    val injectSoundCloudSigninFitScript: Boolean,
    val scheduleSoundCloudUpsellWatchdog: Boolean,
    val googleOAuthCheckAction: GoogleOAuthCheckAction,
)

/** 登录弹窗运行时配置刷新状态快照。 */
internal data class LoginDialogConfigState(
    val isDaylight: Boolean,
    val isZh: Boolean,
    val isInMultiWindowMode: Boolean,
    val palette: SourceWebLoginDialogPalette,
    val lightSystemBars: Boolean,
    val mainWebViewBackgroundColorInt: Int,
)

/** 登录弹窗运行时配置刷新判定结果。 */
internal data class LoginDialogConfigRefreshDecision(
    val nextState: LoginDialogConfigState,
    val themeChanged: Boolean,
    val localeChanged: Boolean,
    val multiWindowChanged: Boolean,
    val shouldRefreshUi: Boolean,
)

/**
 * 音源 WebView 登录无状态策略与纯 Kotlin 决策集合。
 * 供 `SourceWebViewLoginDialog` 及其薄转发门面复用，并支持无 Android 运行时的确定性 JVM 单元测试。
 */
object SourceWebLoginPolicy {
    const val MAX_MAIN_RENDERER_RECOVERY_ATTEMPTS = 1
    internal const val SOUNDCLOUD_DARK_WEBVIEW_BG_INT: Int = 0xFF111116.toInt()
    internal const val WHITE_WEBVIEW_BG_INT: Int = 0xFFFFFFFF.toInt()

    /** 判断语言环境是否为中文（优先使用传入 Locale，缺省回退至 `Locale.getDefault()`）。 */
    fun isChineseLocale(locale: Locale? = null): Boolean {
        val resolved = locale ?: Locale.getDefault()
        return resolved.language.lowercase(Locale.US).startsWith("zh")
    }

    /** 根据音源 ID、深浅色极性与是否为 OAuth 子弹窗，计算 WebView 宿主底色。 */
    fun resolveMainWebViewBackgroundColorInt(
        sourceId: String,
        isDaylight: Boolean,
        isPopup: Boolean = false,
    ): Int {
        val isSoundCloud = sourceId.trim().equals("soundcloud", ignoreCase = true)
        return if (isSoundCloud && !isPopup && !isDaylight) {
            SOUNDCLOUD_DARK_WEBVIEW_BG_INT
        } else {
            WHITE_WEBVIEW_BG_INT
        }
    }

    /** 计算登录弹窗在宿主配置/多窗口/主题变更时的目标外观快照与重绘判定。 */
    internal fun resolveDialogConfigRefresh(
        previous: LoginDialogConfigState?,
        sourceId: String,
        effectiveIsDaylight: Boolean,
        locale: Locale? = null,
        isInMultiWindowMode: Boolean = false,
        forceRefresh: Boolean = false,
    ): LoginDialogConfigRefreshDecision {
        val isZh = isChineseLocale(locale)
        val palette = SourceWebLoginDialogPalette.resolve(effectiveIsDaylight)
        val mainWebViewBg = resolveMainWebViewBackgroundColorInt(
            sourceId = sourceId,
            isDaylight = effectiveIsDaylight,
            isPopup = false,
        )
        val nextState = LoginDialogConfigState(
            isDaylight = effectiveIsDaylight,
            isZh = isZh,
            isInMultiWindowMode = isInMultiWindowMode,
            palette = palette,
            lightSystemBars = palette.lightSystemBars,
            mainWebViewBackgroundColorInt = mainWebViewBg,
        )
        val themeChanged = previous == null || previous.isDaylight != nextState.isDaylight
        val localeChanged = previous == null || previous.isZh != nextState.isZh
        val multiWindowChanged = previous == null || previous.isInMultiWindowMode != nextState.isInMultiWindowMode
        val shouldRefreshUi = forceRefresh || themeChanged || localeChanged || multiWindowChanged
        return LoginDialogConfigRefreshDecision(
            nextState = nextState,
            themeChanged = themeChanged,
            localeChanged = localeChanged,
            multiWindowChanged = multiWindowChanged,
            shouldRefreshUi = shouldRefreshUi,
        )
    }

    /**
     * Clean desktop Chrome User-Agent used for SoundCloud sign-in so `https://soundcloud.com/signin`
     * responds with HTTP 200 and mounts the real `secure.soundcloud.com/web-auth` form instead of
     * 307-redirecting to `m.soundcloud.com/signin` (whose Next.js shell stalls on a spinner +
     * "Enjoy the full SoundCloud experience in the app" upsell page inside Android WebView).
     */
    const val DESKTOP_LOGIN_USER_AGENT =
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"

    internal val SOUNDCLOUD_AUTH_COOKIE_NAMES = setOf(
        "oauth_token",
        "oauth_session",
        "connect_session",
    )

    // Fits SoundCloud's desktop `secure.soundcloud.com/web-auth` iframe cleanly to phone & tablet viewports
    // while keeping the parent `soundcloud.com/signin` document alive so PKCE sessionStorage & cookies work.
    internal const val SOUNDCLOUD_SIGNIN_FIT_SCRIPT =
        "(function(){" +
            "if(!document.querySelector('meta[name=\"viewport\"]')){" +
            "var m=document.createElement('meta');m.name='viewport';m.content='width=device-width, initial-scale=1.0';document.head&&document.head.appendChild(m);" +
            "}" +
            "function fit(){" +
            "var f=document.querySelector('iframe[src*=\"secure.soundcloud.com/web-auth\"]');" +
            "if(!f)return false;" +
            "var el=f.parentElement;" +
            "while(el&&el!==document.documentElement){" +
            "el.style.setProperty('transform','none','important');" +
            "el.style.setProperty('min-width','0','important');" +
            "el.style.setProperty('max-width','100vw','important');" +
            "el.style.setProperty('left','0','important');" +
            "el.style.setProperty('margin','0','important');" +
            "el.style.setProperty('padding','0','important');" +
            "el=el.parentElement;" +
            "}" +
            "document.documentElement.style.setProperty('min-width','0','important');" +
            "document.documentElement.style.setProperty('overflow-x','hidden','important');" +
            "document.body&&document.body.style.setProperty('min-width','0','important');" +
            "document.body&&document.body.style.setProperty('overflow-x','hidden','important');" +
            "f.style.setProperty('position','fixed','important');" +
            "f.style.setProperty('top','0','important');" +
            "f.style.setProperty('left','0','important');" +
            "f.style.setProperty('width','100vw','important');" +
            "f.style.setProperty('height','100vh','important');" +
            "f.style.setProperty('max-width','100vw','important');" +
            "f.style.setProperty('max-height','100vh','important');" +
            "f.style.setProperty('border','0','important');" +
            "f.style.setProperty('z-index','2147483000','important');" +
            "return true;" +
            "}" +
            "if(!fit()){var n=0;var iv=setInterval(function(){n++;if(fit()||n>40)clearInterval(iv);},250);}" +
            "})();"

    internal const val SOUNDCLOUD_UPSELL_DETECT_SCRIPT =
        "(function(){" +
            "if(document.querySelector('iframe[src*=\"secure.soundcloud.com/web-auth\"]')||document.querySelector('input[name=\"email\"],input[type=\"email\"],input[type=\"password\"]'))return 'ready';" +
            "var t=(document.body&&document.body.innerText)||'';" +
            "if(/enjoy the full soundcloud experience in the app|get it on/i.test(t))return 'upsell';" +
            "return 'pending';" +
            "})();"

    private val URL_EXTRACT_REGEX = Regex("https://[^\\s<>\"'\\)\\]]+", RegexOption.IGNORE_CASE)
    private val GOOGLE_DOMAIN_REGEX = Regex("^(?:[a-z0-9-]+\\.)?google(?:\\.[a-z]{2,3}){1,2}$", RegexOption.IGNORE_CASE)
    private val OAUTH_EXACT_HOSTS = setOf(
        "accounts.google.com",
        "accounts.youtube.com",
        "appleid.apple.com",
        "idmsa.apple.com",
        "challenges.cloudflare.com",
    )
    private val OAUTH_HOST_SUFFIXES = setOf(
        ".google.com",
        ".gstatic.com",
        ".googleusercontent.com",
        ".googleapis.com",
        ".apple.com",
        ".icloud.com",
        ".facebook.com",
        ".fbcdn.net",
        ".cloudflare.com",
        ".hcaptcha.com",
        ".recaptcha.net",
        ".arkoselabs.com",
        ".funcaptcha.com",
        ".cloudfront.net",
        ".soundcloud.cloud",
        ".datadome.co",
        ".auth0.com",
        ".okta.com",
    )

    private val GOOGLE_BLOCKED_TEXT_REGEX = Regex(
        "disallowed_useragent|couldn.?t sign you in|browser or app may not be secure|try using a different browser|" +
            "此浏览器或应用可能不安全|浏览器或应用可能不安全|请尝试使用其他浏览器|" +
            "這個瀏覽器或應用程式可能不安全|請嘗試使用其他瀏覽器|" +
            "このブラウザまたはアプリは安全でない可能性があります",
        RegexOption.IGNORE_CASE,
    )

    /**
     * Computes root and toolbar paddings for Edge-to-Edge dialog layout:
     * - Top safe-area / display-cutout inset is added to the toolbar's top padding so the dark toolbar
     *   background extends naturally behind the status bar.
     * - Left/right safe-area insets and `max(systemBarsAndCutoutBottom, imeBottom)` (never summed)
     *   are applied to the root container so bottom controls and login forms clear both gesture bars and IME.
     */
    fun computeDialogInsetPadding(
        systemBarsAndCutoutLeft: Int,
        systemBarsAndCutoutTop: Int,
        systemBarsAndCutoutRight: Int,
        systemBarsAndCutoutBottom: Int,
        imeBottom: Int,
        baseToolbarHorizontalPx: Int,
        baseToolbarVerticalPx: Int,
    ): DialogInsetPadding {
        val safeLeft = maxOf(0, systemBarsAndCutoutLeft)
        val safeTop = maxOf(0, systemBarsAndCutoutTop)
        val safeRight = maxOf(0, systemBarsAndCutoutRight)
        val safeBottom = maxOf(0, maxOf(systemBarsAndCutoutBottom, imeBottom))
        val baseH = maxOf(0, baseToolbarHorizontalPx)
        val baseV = maxOf(0, baseToolbarVerticalPx)
        return DialogInsetPadding(
            rootLeft = safeLeft,
            rootTop = 0,
            rootRight = safeRight,
            rootBottom = safeBottom,
            toolbarLeft = baseH,
            toolbarTop = baseV + safeTop,
            toolbarRight = baseH,
            toolbarBottom = baseV,
        )
    }

    /** Resolves back-navigation precedence across OAuth popup WebView, main WebView, and dialog dismissal. */
    fun resolveBackAction(
        hasPopupWebView: Boolean,
        popupCanGoBack: Boolean,
        mainCanGoBack: Boolean,
    ): LoginBackAction = when {
        hasPopupWebView && popupCanGoBack -> LoginBackAction.POPUP_GO_BACK
        hasPopupWebView -> LoginBackAction.CLOSE_POPUP
        mainCanGoBack -> LoginBackAction.MAIN_GO_BACK
        else -> LoginBackAction.DISMISS_DIALOG
    }

    /**
     * Returns `true` when the login dialog should intercept Back presses (popup open or main WebView
     * can go back), and `false` at the root level so Android 13+ predictive back animation runs natively.
     */
    fun shouldInterceptBackGesture(
        hasPopupWebView: Boolean,
        popupCanGoBack: Boolean,
        mainCanGoBack: Boolean,
    ): Boolean = resolveBackAction(
        hasPopupWebView = hasPopupWebView,
        popupCanGoBack = popupCanGoBack,
        mainCanGoBack = mainCanGoBack,
    ) != LoginBackAction.DISMISS_DIALOG

    /** Decides how to handle a WebView renderer exit without crashing the host application process. */
    fun resolveRenderProcessGoneOutcome(
        target: RenderProcessGoneTarget,
        settled: Boolean,
        hostAlive: Boolean,
        mainGoneCountAfterEvent: Int,
        maxMainRecoveryAttempts: Int = MAX_MAIN_RENDERER_RECOVERY_ATTEMPTS,
    ): RenderProcessGoneOutcome {
        if (target == RenderProcessGoneTarget.STALE) {
            return RenderProcessGoneOutcome.IGNORE_STALE
        }
        if (settled || !hostAlive) {
            return RenderProcessGoneOutcome.CLEANUP_ONLY
        }
        return when (target) {
            RenderProcessGoneTarget.POPUP -> RenderProcessGoneOutcome.DESTROY_POPUP_AND_NOTIFY
            RenderProcessGoneTarget.MAIN -> {
                if (mainGoneCountAfterEvent <= maxMainRecoveryAttempts) {
                    RenderProcessGoneOutcome.RECREATE_MAIN_WEBVIEW
                } else {
                    RenderProcessGoneOutcome.FINISH_FAILED
                }
            }
            RenderProcessGoneTarget.STALE -> RenderProcessGoneOutcome.IGNORE_STALE
        }
    }

    /**
     * Chooses a safe HTTPS recovery URL after the main login WebView renderer terminates.
     * Keeps only validated HTTPS URLs belonging to the source's authenticated cookie domains;
     * falls back to [SourceProxyPolicy.loginUrl] otherwise.
     */
    fun resolveRenderProcessRecoveryUrl(
        currentUrl: String?,
        policy: SourceProxyPolicy,
    ): String {
        val trimmed = currentUrl?.trim().orEmpty()
        if (trimmed.isEmpty()) return policy.loginUrl
        return if (isAllowedCookieCaptureUrl(trimmed, policy)) trimmed else policy.loginUrl
    }

    /** Builds standard browser request headers (including locale-aware `Accept-Language`) for login navigations. */
    fun buildLoginRequestHeaders(locale: Locale = Locale.getDefault()): Map<String, String> {
        val lang = locale.language.lowercase(Locale.US)
        val country = locale.country.uppercase(Locale.US)
        val acceptLanguage = when {
            lang == "zh" && (country == "TW" || country == "HK" || country == "MO") ->
                "zh-TW,zh;q=0.9,en-US;q=0.8,en;q=0.7"
            lang == "zh" ->
                "zh-CN,zh;q=0.9,en-US;q=0.8,en;q=0.7"
            lang.isNotEmpty() && lang != "en" -> {
                val tag = if (country.isNotEmpty()) "$lang-$country" else lang
                "$tag,$lang;q=0.9,en-US;q=0.8,en;q=0.7"
            }
            else -> "en-US,en;q=0.9"
        }
        return mapOf("Accept-Language" to acceptLanguage)
    }

    /** True when a Google OAuth URL explicitly indicates an embedded WebView rejection. */
    fun isGoogleOAuthBlockedUrl(rawUrl: String?): Boolean {
        val trimmed = rawUrl?.trim().orEmpty()
        if (trimmed.isEmpty() || !isGoogleOAuthUrl(trimmed)) return false
        val lower = trimmed.lowercase(Locale.US)
        return lower.contains("disallowed_useragent") || lower.contains("/signin/rejected")
    }

    /** True when rendered Google OAuth page text (EN/ZH-CN/ZH-TW/JA) indicates WebView rejection. */
    fun isGoogleWebViewBlockedText(rawText: String?): Boolean {
        val trimmed = rawText?.trim().orEmpty()
        if (trimmed.isEmpty() || trimmed == "null") return false
        val decoded = if (trimmed.length >= 2 && trimmed.startsWith("\"") && trimmed.endsWith("\"")) {
            try {
                org.json.JSONArray("[$trimmed]").optString(0, trimmed)
            } catch (_: Exception) {
                trimmed
            }
        } else {
            trimmed
        }
        return GOOGLE_BLOCKED_TEXT_REGEX.containsMatchIn(decoded)
    }

    /**
     * Chooses the safest HTTPS URL when handing off to the system browser / Chrome Custom Tabs.
     * Never hands off a dead Google OAuth popup URL (whose `window.opener` cannot survive across browser sandboxes);
     * falls back to the source's main login page instead.
     */
    fun resolveExternalBrowserUrl(currentUrl: String?, policy: SourceProxyPolicy): String {
        val trimmed = currentUrl?.trim().orEmpty()
        if (!trimmed.startsWith("https://", ignoreCase = true)) {
            return policy.loginUrl
        }
        if (isGoogleOAuthUrl(trimmed)) {
            return policy.loginUrl
        }
        return trimmed
    }

    /**
     * True only when `rawUrl` is a valid HTTPS URL (without userinfo) whose normalized host
     * is explicitly authorized for cookie attachment by `policy.shouldAttachCookie(host)`.
     * Prevents cross-origin cookie capture and session fixation from untrusted HTTPS pages.
     */
    fun isAllowedCookieCaptureUrl(rawUrl: String?, policy: SourceProxyPolicy): Boolean {
        val trimmed = rawUrl?.trim().orEmpty()
        if (trimmed.isEmpty()) return false
        val uri = try {
            URI(trimmed)
        } catch (_: Exception) {
            return false
        }
        val scheme = uri.scheme?.lowercase(Locale.US).orEmpty()
        if (scheme != "https") return false
        if (uri.rawUserInfo != null) return false
        val host = uri.host?.lowercase(Locale.US).orEmpty()
        if (host.isEmpty()) return false
        return policy.shouldAttachCookie(host)
    }

    /**
     * Syntax-only check for HTTP(S) URLs safe to pass to Android CookieManager.getCookie().
     * Callers capturing authentication cookies MUST use [isAllowedCookieCaptureUrl] instead.
     */
    fun isHttpCookieCheckUrl(rawUrl: String?): Boolean {
        val trimmed = rawUrl?.trim().orEmpty()
        return trimmed.startsWith("https://", ignoreCase = true) ||
            trimmed.startsWith("http://", ignoreCase = true)
    }

    /**
     * Resolves the WebView User-Agent for a specific source login flow.
     * SoundCloud uses a clean desktop Chrome UA to bypass `m.soundcloud.com`'s app-upsell shell
     * and load `soundcloud.com/signin` + its embedded `secure.soundcloud.com/web-auth` form directly.
     */
    fun resolveLoginUserAgent(sourceId: String, rawUa: String?): String {
        if (sourceId.trim().equals("soundcloud", ignoreCase = true)) {
            return DESKTOP_LOGIN_USER_AGENT
        }
        return sanitizeLoginUserAgent(rawUa)
    }

    internal fun isSoundCloudDesktopSigninUrl(rawUrl: String?): Boolean {
        val host = tryParseHost(rawUrl?.trim().orEmpty())?.lowercase(Locale.US).orEmpty()
        return host == "soundcloud.com" || host == "www.soundcloud.com"
    }

    internal fun isSoundCloudMobileHost(rawUrl: String?): Boolean {
        val host = tryParseHost(rawUrl?.trim().orEmpty())?.lowercase(Locale.US).orEmpty()
        return host == "m.soundcloud.com" || host == "mobi.soundcloud.com"
    }

    /**
     * Strips Android WebView markers (`; wv`, `Version/x.y`) that Google OAuth rejects with
     * `403 disallowed_useragent`, falling back to a clean mobile Chrome User-Agent.
     */
    fun sanitizeLoginUserAgent(rawUa: String?): String {
        val trimmed = rawUa?.trim().orEmpty()
        if (trimmed.isEmpty()) return SourceProxyRegistry.DEFAULT_USER_AGENT
        val cleaned = trimmed
            .replace(Regex(";\\s*wv(?=\\))", RegexOption.IGNORE_CASE), "")
            .replace(Regex("\\bwv\\b", RegexOption.IGNORE_CASE), "")
            .replace(Regex("\\s*Version/\\d+(?:\\.\\d+)*", RegexOption.IGNORE_CASE), "")
            .replace(Regex("\\s{2,}"), " ")
            .trim()
        if (cleaned.isEmpty() || !cleaned.contains("Chrome/", ignoreCase = true)) {
            return SourceProxyRegistry.DEFAULT_USER_AGENT
        }
        return cleaned
    }

    /** True when `host` belongs to a trusted third-party OAuth / CAPTCHA / SSO domain used during sign-in. */
    fun isAllowedOAuthHost(rawHost: String?): Boolean {
        val host = rawHost?.trim()?.lowercase(Locale.US).orEmpty()
        if (host.isEmpty()) return false
        if (OAUTH_EXACT_HOSTS.contains(host)) return true
        if (OAUTH_HOST_SUFFIXES.any { suffix -> host.endsWith(suffix) }) return true
        return GOOGLE_DOMAIN_REGEX.matches(host)
    }

    /** True when `rawUrl` points to a Google OAuth endpoint. */
    fun isGoogleOAuthUrl(rawUrl: String?): Boolean {
        val uri = try {
            URI(rawUrl?.trim().orEmpty())
        } catch (_: Exception) {
            return false
        }
        val host = uri.host?.lowercase(Locale.US).orEmpty()
        return host == "accounts.google.com" || GOOGLE_DOMAIN_REGEX.matches(host)
    }

    /**
     * Classifies a WebView navigation request during source login:
     * - Allows source policy hosts and OAuth/CAPTCHA hosts inside the WebView.
     * - Extracts HTTPS `browser_fallback_url` from Android `intent://` links when whitelisted.
     * - Blocks custom app schemes (`intent://`, `bandcamp://`, `soundcloud://`, `market://`, etc.)
     *   so WebView never renders `ERR_UNKNOWN_URL_SCHEME` white screens.
     */
    fun classifyLoginNavigationUrl(rawUrl: String?, policy: SourceProxyPolicy): LoginNavigationDecision {
        val url = rawUrl?.trim().orEmpty()
        if (url.isEmpty()) return LoginNavigationDecision(LoginUrlAction.BLOCK_CUSTOM_SCHEME)
        if (url.equals("about:blank", ignoreCase = true)) {
            return LoginNavigationDecision(LoginUrlAction.ALLOW_IN_WEBVIEW)
        }
        if (url.startsWith("intent://", ignoreCase = true)) {
            val fallback = extractIntentBrowserFallbackUrl(url)
            if (fallback != null && isAllowedLoginHttpUrl(fallback, policy)) {
                return LoginNavigationDecision(
                    action = LoginUrlAction.FALLBACK_HTTPS_URL,
                    fallbackUrl = fallback,
                    isOAuthHost = isAllowedOAuthHost(tryParseHost(fallback)),
                )
            }
            return LoginNavigationDecision(LoginUrlAction.BLOCK_CUSTOM_SCHEME)
        }
        val uri = try {
            URI(url)
        } catch (_: Exception) {
            return LoginNavigationDecision(LoginUrlAction.BLOCK_CUSTOM_SCHEME)
        }
        val scheme = uri.scheme?.lowercase(Locale.US).orEmpty()
        if (scheme != "https" && scheme != "http") {
            return LoginNavigationDecision(LoginUrlAction.BLOCK_CUSTOM_SCHEME)
        }
        val host = uri.host?.lowercase(Locale.US).orEmpty()
        if (host.isEmpty()) {
            return LoginNavigationDecision(LoginUrlAction.BLOCK_CUSTOM_SCHEME)
        }
        val oauth = isAllowedOAuthHost(host)
        // Allow standard HTTPS navigations in the user-driven login WebView so intermediate OAuth/SSO/bot-check
        // redirects never hang blank; Keystore capture still strictly reads policy.loginCookieDomain only.
        if (scheme == "https" || policy.isHostAllowed(host) || oauth) {
            return LoginNavigationDecision(
                action = LoginUrlAction.ALLOW_IN_WEBVIEW,
                isOAuthHost = oauth,
            )
        }
        return LoginNavigationDecision(LoginUrlAction.BLOCK_CUSTOM_SCHEME)
    }

    /** 将 WebViewClient.shouldOverrideUrlLoading 请求解析为可执行的结构化决策。 */
    fun resolveWebViewNavigationHandling(
        targetUrl: String,
        policy: SourceProxyPolicy,
    ): WebViewNavigationHandling {
        val decision = classifyLoginNavigationUrl(targetUrl, policy)
        return when (decision.action) {
            LoginUrlAction.ALLOW_IN_WEBVIEW -> WebViewNavigationHandling.AllowAndCheckCookies(targetUrl)
            LoginUrlAction.FALLBACK_HTTPS_URL -> {
                val fallback = decision.fallbackUrl
                if (!fallback.isNullOrBlank()) {
                    WebViewNavigationHandling.LoadFallbackUrl(fallback)
                } else {
                    WebViewNavigationHandling.BlockScheme(
                        targetUrl.substringBefore(':', "").lowercase(Locale.US),
                    )
                }
            }
            LoginUrlAction.BLOCK_CUSTOM_SCHEME -> WebViewNavigationHandling.BlockScheme(
                targetUrl.substringBefore(':', "").lowercase(Locale.US),
            )
        }
    }

    /** 决策 doUpdateVisitedHistory 对 Google OAuth 页面的受限检测行为。 */
    fun resolveVisitedHistoryGoogleOAuthAction(url: String?): GoogleOAuthCheckAction {
        val safeUrl = url.orEmpty()
        if (!isGoogleOAuthUrl(safeUrl)) return GoogleOAuthCheckAction.NONE
        return if (isGoogleOAuthBlockedUrl(safeUrl)) {
            GoogleOAuthCheckAction.SHOW_BLOCKED_BANNER
        } else {
            GoogleOAuthCheckAction.SCHEDULE_CHECK_ONLY
        }
    }

    /** 决策 onPageFinished 后的引导更新、SoundCloud 适配脚本与 Google OAuth 受限探测行为。 */
    fun resolvePageFinishedDecision(
        url: String?,
        sourceId: String,
        isPopup: Boolean,
    ): PageFinishedDecision {
        val safeUrl = url.orEmpty()
        if (!safeUrl.startsWith("https://")) {
            return PageFinishedDecision(
                updateContextualGuidance = false,
                injectSoundCloudSigninFitScript = false,
                scheduleSoundCloudUpsellWatchdog = false,
                googleOAuthCheckAction = GoogleOAuthCheckAction.NONE,
            )
        }
        val isMainSoundCloud = !isPopup && sourceId.equals("soundcloud", ignoreCase = true)
        val googleAction = if (isGoogleOAuthUrl(safeUrl)) {
            if (isGoogleOAuthBlockedUrl(safeUrl)) {
                GoogleOAuthCheckAction.SHOW_BLOCKED_BANNER
            } else {
                GoogleOAuthCheckAction.PROBE_AND_SCHEDULE_CHECK
            }
        } else {
            GoogleOAuthCheckAction.NONE
        }
        return PageFinishedDecision(
            updateContextualGuidance = true,
            injectSoundCloudSigninFitScript = isMainSoundCloud && isSoundCloudDesktopSigninUrl(safeUrl),
            scheduleSoundCloudUpsellWatchdog = isMainSoundCloud,
            googleOAuthCheckAction = googleAction,
        )
    }

    /** 决策 onReceivedError 是否应展示内联错误横幅并返回对应本地化文案。 */
    fun resolveMainFrameErrorBannerMessage(
        isForMainFrame: Boolean,
        failingUrl: String?,
        description: String?,
        isZh: Boolean,
    ): String? {
        if (!isForMainFrame) return null
        val url = failingUrl.orEmpty()
        val desc = description.orEmpty()
        return if (isGoogleOAuthUrl(url)) {
            if (isZh) {
                "Google 登录页在内置网页中加载受限（$desc）。可改用邮箱密码登录，或点击下方「在外部浏览器打开」。"
            } else {
                "Google sign-in could not load in the embedded WebView ($desc). Use email/password login or open in your external browser."
            }
        } else {
            if (isZh) {
                "登录页面加载失败（$desc）。请点「重试页面」，或切换到外部浏览器完成登录。"
            } else {
                "Login page failed to load ($desc). Tap Reload or continue in your external browser."
            }
        }
    }

    /** 决策 onReceivedHttpError 是否应展示 Google WebView 受限横幅。 */
    fun shouldShowGoogleBlockedBannerOnHttpError(
        isForMainFrame: Boolean,
        statusCode: Int?,
        failingUrl: String?,
    ): Boolean = isForMainFrame && statusCode == 403 && isGoogleOAuthUrl(failingUrl)

    private fun tryParseHost(rawUrl: String): String? = try {
        URI(rawUrl).host
    } catch (_: Exception) {
        null
    }

    private fun isAllowedLoginHttpUrl(rawUrl: String, policy: SourceProxyPolicy): Boolean {
        val uri = try {
            URI(rawUrl)
        } catch (_: Exception) {
            return false
        }
        val scheme = uri.scheme?.lowercase(Locale.US).orEmpty()
        if (scheme != "https") return false
        val host = uri.host?.lowercase(Locale.US).orEmpty()
        return policy.isHostAllowed(host) || isAllowedOAuthHost(host)
    }

    internal fun extractIntentBrowserFallbackUrl(intentUrl: String): String? {
        val match = Regex("(?:^|;)S\\.browser_fallback_url=([^;]+)", RegexOption.IGNORE_CASE).find(intentUrl)
            ?: return null
        return try {
            val decoded = URLDecoder.decode(match.groupValues[1], "UTF-8").trim()
            decoded.takeIf { it.startsWith("https://", ignoreCase = true) }
        } catch (_: Exception) {
            null
        }
    }

    /**
     * Validates that `rawUrl` is an HTTPS verification/login link strictly belonging to `sourceId`'s
     * authenticated domain (e.g. `bandcamp.com` / `*.bandcamp.com`, or `soundcloud.com` / `*.soundcloud.com`).
     */
    fun isVerificationUrlForSource(
        sourceId: String,
        rawUrl: String?,
        registry: SourceProxyRegistry = SourceProxyRegistry(),
    ): Boolean {
        val policy = registry.get(sourceId) ?: return false
        val uri = registry.parseHttpsUri(rawUrl.orEmpty()) ?: return false
        val host = uri.host?.lowercase(Locale.US).orEmpty()
        return policy.shouldAttachCookie(host)
    }

    /**
     * Scans shared text or clipboard text for a whitelisted Bandcamp/SoundCloud HTTPS verification URL.
     */
    fun extractVerificationLink(
        rawText: String?,
        preferredSourceId: String? = null,
        registry: SourceProxyRegistry = SourceProxyRegistry(),
    ): DetectedVerificationLink? {
        val text = rawText?.trim().orEmpty()
        if (text.isEmpty()) return null
        val candidateOrder = buildList {
            val pref = preferredSourceId?.trim()?.lowercase(Locale.US)
            if (!pref.isNullOrEmpty()) add(pref)
            for (known in listOf("bandcamp", "soundcloud")) {
                if (known != pref) add(known)
            }
        }
        val matches = URL_EXTRACT_REGEX.findAll(text).map {
            it.value.trimEnd('.', ',', ';', ')', ']', '>', '"', '\'')
        }.toList()
        for (url in matches) {
            for (sourceId in candidateOrder) {
                if (isVerificationUrlForSource(sourceId, url, registry)) {
                    return DetectedVerificationLink(sourceId = sourceId, url = url)
                }
            }
        }
        return null
    }

    /** True when `url` is an email-verification / 2FA challenge step where returning from Mail should probe. */
    fun isVerificationStepUrl(sourceId: String, rawUrl: String?): Boolean {
        val lower = rawUrl?.trim()?.lowercase(Locale.US).orEmpty()
        if (lower.isEmpty()) return false
        val keywords = listOf(
            "verify",
            "two_factor",
            "2fa",
            "email_code",
            "check_email",
            "challenge",
            "confirm",
            "magic",
        )
        if (keywords.any { lower.contains(it) }) return true
        return sourceId.equals("bandcamp", ignoreCase = true) && lower.contains("/login")
    }

    /**
     * Decides whether returning to the dialog from background should trigger a gentle WebView reload
     * after CookieManager flush/re-check. Avoids wiping an active login form during brief password-manager switches.
     */
    fun shouldReloadOnResume(sourceId: String, currentUrl: String?, elapsedBackgroundMs: Long): Boolean {
        if (elapsedBackgroundMs < 1500L) return false
        val lower = currentUrl?.trim()?.lowercase(Locale.US).orEmpty()
        if (lower.isEmpty()) return false
        val explicitVerifyKeywords = listOf(
            "verify",
            "two_factor",
            "2fa",
            "email_code",
            "check_email",
            "challenge",
            "confirm",
            "magic",
        )
        if (explicitVerifyKeywords.any { lower.contains(it) }) return true
        // Bandcamp email verification often keeps the URL at /login?from=... after submitting credentials;
        // only auto-reload if the user spent >= 4s away (e.g. opened Mail app).
        return sourceId.equals("bandcamp", ignoreCase = true) &&
            lower.contains("bandcamp.com/login") &&
            elapsedBackgroundMs >= 4000L
    }

    /** Validates that a WebView CookieManager header contains a real, non-placeholder required session cookie. */
    fun isCapturedAuthCookieValid(rawCookie: String?, requiredCookieName: String): Boolean {
        val token = AndroidSourceHttpProxy.extractCookieValue(rawCookie, requiredCookieName) ?: return false
        val trimmed = token.trim()
        if (trimmed.isEmpty() || trimmed == "0" || trimmed.equals("null", ignoreCase = true) || trimmed.equals("undefined", ignoreCase = true)) {
            return false
        }
        return trimmed.length >= 6
    }

    private const val TAG = "FoliaSourceWebLogin"
    private val DEFAULT_WARNING_LOGGER: (String) -> Unit = { msg -> Log.w(TAG, msg) }

    /**
     * Clears prior session auth cookies before a fresh login without nuking SoundCloud's anonymous
     * device/anti-bot cookies (`sc_anonymous_id`, `datadome`) that `web-auth` relies on.
     */
    fun clearAuthSessionCookies(
        policy: SourceProxyPolicy,
        cookieStore: LoginCookieStoreAdapter = AndroidLoginCookieStoreAdapter,
        warningLogger: (String) -> Unit = DEFAULT_WARNING_LOGGER,
    ) {
        if (!policy.sourceId.equals("soundcloud", ignoreCase = true)) {
            clearPolicyCookies(policy, cookieStore, warningLogger)
            return
        }
        val domains = buildList {
            add(policy.loginCookieDomain)
            addAll(policy.additionalCookieDomains)
        }.distinct()
        try {
            for (domainUrl in domains) {
                for (cookieName in SOUNDCLOUD_AUTH_COOKIE_NAMES) {
                    cookieStore.setCookie(domainUrl, "$cookieName=; Max-Age=0; Path=/")
                }
            }
            cookieStore.flush()
        } catch (err: Exception) {
            // Best-effort auth session cookie cleanup.
            warningLogger("[SourceWebLoginPolicy] clearAuthSessionCookies failed (source=${policy.sourceId}): ${err.javaClass.simpleName}")
        }
    }

    fun clearPolicyCookies(
        policy: SourceProxyPolicy,
        cookieStore: LoginCookieStoreAdapter = AndroidLoginCookieStoreAdapter,
        warningLogger: (String) -> Unit = DEFAULT_WARNING_LOGGER,
    ) {
        clearDomainCookies(policy.loginCookieDomain, cookieStore, warningLogger)
        for (extra in policy.additionalCookieDomains) {
            clearDomainCookies(extra, cookieStore, warningLogger)
        }
    }

    fun clearDomainCookies(
        domainUrl: String,
        cookieStore: LoginCookieStoreAdapter = AndroidLoginCookieStoreAdapter,
        warningLogger: (String) -> Unit = DEFAULT_WARNING_LOGGER,
    ) {
        try {
            val existing = cookieStore.getCookie(domainUrl) ?: return
            for (pair in existing.split(';')) {
                val name = pair.substringBefore('=').trim()
                if (name.isNotEmpty()) {
                    cookieStore.setCookie(domainUrl, "$name=; Max-Age=0; Path=/")
                }
            }
            cookieStore.flush()
        } catch (err: Exception) {
            // Best-effort cookie cleanup.
            val host = tryParseHost(domainUrl)?.lowercase(Locale.US)?.takeIf { it.isNotBlank() } ?: "unknown-host"
            warningLogger("[SourceWebLoginPolicy] clearDomainCookies failed (host=$host): ${err.javaClass.simpleName}")
        }
    }
}
