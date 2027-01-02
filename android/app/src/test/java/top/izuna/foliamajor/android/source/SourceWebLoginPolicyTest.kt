package top.izuna.foliamajor.android.source

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Locale

// SourceWebLoginPolicy 纯 JVM 单元测试：表驱动覆盖 8 个零引用安全与策略纯函数。
class SourceWebLoginPolicyTest {

    @Test
    fun isChineseLocaleCoversExplicitLocalesCaseAndDefaultFallback() {
        val cases = listOf(
            Locale.forLanguageTag("zh") to true,
            Locale.forLanguageTag("zh-CN") to true,
            Locale.forLanguageTag("zh-Hant-TW") to true,
            Locale.Builder().setLanguage("ZH").setRegion("CN").build() to true,
            Locale.US to false,
            Locale.JAPAN to false,
            Locale.forLanguageTag("fr-FR") to false,
        )
        for ((locale, expected) in cases) {
            assertEquals("locale=${locale.toLanguageTag()}", expected, SourceWebLoginPolicy.isChineseLocale(locale))
        }

        val previousDefault = Locale.getDefault()
        try {
            Locale.setDefault(Locale.SIMPLIFIED_CHINESE)
            assertTrue(SourceWebLoginPolicy.isChineseLocale(null))

            Locale.setDefault(Locale.US)
            assertFalse(SourceWebLoginPolicy.isChineseLocale(null))
        } finally {
            Locale.setDefault(previousDefault)
        }
    }

    @Test
    fun isSoundCloudDesktopSigninUrlAndMobileHostValidateExactHostsAndRejectSpoofs() {
        val desktopCases = listOf(
            "https://soundcloud.com/signin" to true,
            "https://www.soundcloud.com/signin" to true,
            "  HTTPS://WWW.SOUNDCLOUD.COM/signin?next=/you  " to true,
            "https://m.soundcloud.com/signin" to false,
            "https://mobi.soundcloud.com/signin" to false,
            "https://evilsoundcloud.com/signin" to false,
            "https://soundcloud.com.evil.test/signin" to false,
            "https://bandcamp.com/login" to false,
            "" to false,
            "   " to false,
            null to false,
            "not a valid uri [bad]" to false,
        )
        for ((url, expected) in desktopCases) {
            assertEquals("desktop url=$url", expected, SourceWebLoginPolicy.isSoundCloudDesktopSigninUrl(url))
        }

        val mobileCases = listOf(
            "https://m.soundcloud.com/signin" to true,
            "https://mobi.soundcloud.com/login" to true,
            "  HTTPS://M.SOUNDCLOUD.COM/signin  " to true,
            "https://soundcloud.com/signin" to false,
            "https://www.soundcloud.com/signin" to false,
            "https://evilm.soundcloud.com/signin" to false,
            "https://m.soundcloud.com.evil.test/signin" to false,
            "" to false,
            "   " to false,
            null to false,
            "http://[::1" to false,
        )
        for ((url, expected) in mobileCases) {
            assertEquals("mobile url=$url", expected, SourceWebLoginPolicy.isSoundCloudMobileHost(url))
        }
    }

    @Test
    fun isAllowedOAuthHostCoversExactSuffixRegionalRegexAndAdversarialSpoofs() {
        val cases = listOf(
            "accounts.google.com" to true,
            "  ACCOUNTS.GOOGLE.COM  " to true,
            "accounts.youtube.com" to true,
            "appleid.apple.com" to true,
            "idmsa.apple.com" to true,
            "challenges.cloudflare.com" to true,
            "oauth.google.com" to true,
            "www.gstatic.com" to true,
            "lh3.googleusercontent.com" to true,
            "oauth2.googleapis.com" to true,
            "auth.apple.com" to true,
            "id.icloud.com" to true,
            "m.facebook.com" to true,
            "static.fbcdn.net" to true,
            "turnstile.cloudflare.com" to true,
            "newassets.hcaptcha.com" to true,
            "www.recaptcha.net" to true,
            "api.arkoselabs.com" to true,
            "client.funcaptcha.com" to true,
            "d123.cloudfront.net" to true,
            "auth.soundcloud.cloud" to true,
            "geo.datadome.co" to true,
            "login.auth0.com" to true,
            "tenant.okta.com" to true,
            "google.com" to true,
            "google.de" to true,
            "accounts.google.co.jp" to true,
            "www.google.com.hk" to true,
            null to false,
            "" to false,
            "   " to false,
            "evilgoogle.com" to false,
            "google.com.evil.test" to false,
            "accounts.google.com.evil.test" to false,
            "not-cloudflare.com" to false,
            "sub.sub.google.co.uk" to false,
            "bandcamp.com" to false,
        )
        for ((host, expected) in cases) {
            assertEquals("host=$host", expected, SourceWebLoginPolicy.isAllowedOAuthHost(host))
        }
    }

    @Test
    fun isGoogleOAuthUrlMatchesGoogleEndpointsAndRejectsSpoofsOrMalformedUris() {
        val cases = listOf(
            "https://accounts.google.com/o/oauth2/v2/auth?client_id=1" to true,
            "  HTTPS://ACCOUNTS.GOOGLE.COM/ServiceLogin  " to true,
            "https://google.com/accounts" to true,
            "https://accounts.google.co.jp/signin/v2/identifier" to true,
            "https://google.de/signin" to true,
            "https://evilgoogle.com/signin" to false,
            "https://accounts.google.com.evil.test/auth" to false,
            "https://appleid.apple.com/auth/authorize" to false,
            "https://soundcloud.com/signin" to false,
            "" to false,
            "   " to false,
            null to false,
            "https://accounts.google.com/bad space" to false,
        )
        for ((url, expected) in cases) {
            assertEquals("googleUrl=$url", expected, SourceWebLoginPolicy.isGoogleOAuthUrl(url))
        }
    }

    @Test
    fun extractIntentBrowserFallbackUrlExtractsHttpsOnlyAndRejectsUnsafeOrMalformedValues() {
        assertEquals(
            "https://soundcloud.com/signin?from=intent",
            SourceWebLoginPolicy.extractIntentBrowserFallbackUrl(
                "intent://signin#Intent;scheme=soundcloud;S.browser_fallback_url=https%3A%2F%2Fsoundcloud.com%2Fsignin%3Ffrom%3Dintent;end",
            ),
        )
        assertEquals(
            "https://bandcamp.com/login",
            SourceWebLoginPolicy.extractIntentBrowserFallbackUrl(
                "intent://login#Intent;s.browser_fallback_url=https%3A%2F%2Fbandcamp.com%2Flogin;end",
            ),
        )
        assertEquals(
            "https://accounts.google.com/signin",
            SourceWebLoginPolicy.extractIntentBrowserFallbackUrl(
                "S.browser_fallback_url=https%3A%2F%2Faccounts.google.com%2Fsignin;end",
            ),
        )

        val rejectedCases = listOf(
            "intent://signin#Intent;S.browser_fallback_url=http%3A%2F%2Fsoundcloud.com%2Fsignin;end",
            "intent://signin#Intent;S.browser_fallback_url=javascript%3Aalert(1);end",
            "intent://signin#Intent;S.browser_fallback_url=intent%3A%2F%2Fevil;end",
            "intent://signin#Intent;scheme=soundcloud;package=com.soundcloud.android;end",
            "intent://signin#Intent;S.browser_fallback_url=https%3A%2F%2Fsoundcloud.com%2F%ZZ;end",
            "",
        )
        for (intentUrl in rejectedCases) {
            assertNull("expected null for $intentUrl", SourceWebLoginPolicy.extractIntentBrowserFallbackUrl(intentUrl))
        }
    }

    @Test
    fun isVerificationUrlForSourceEnforcesHttpsAndSourceAuthDomains() {
        val registry = SourceProxyRegistry()
        val cases = listOf(
            Triple("bandcamp", "https://bandcamp.com/login_verify?token=abc", true),
            Triple("bandcamp", "https://fan.bandcamp.com/confirm", true),
            Triple("soundcloud", "https://soundcloud.com/signin", true),
            Triple("soundcloud", "https://secure.soundcloud.com/web-auth", true),
            Triple("bandcamp", "https://soundcloud.com/signin", false),
            Triple("soundcloud", "https://bandcamp.com/login", false),
            Triple("bandcamp", "https://evilbandcamp.com/verify", false),
            Triple("bandcamp", "https://bandcamp.com.evil.test/verify", false),
            Triple("soundcloud", "https://accounts.google.com/signin", false),
            Triple("bandcamp", "http://bandcamp.com/login", false),
            Triple("soundcloud", "http://soundcloud.com/signin", false),
            Triple("unknown-source", "https://bandcamp.com/login", false),
            Triple("bandcamp", null, false),
            Triple("bandcamp", "   ", false),
            Triple("bandcamp", "not a url", false),
        )
        for ((sourceId, url, expected) in cases) {
            assertEquals(
                "source=$sourceId url=$url",
                expected,
                SourceWebLoginPolicy.isVerificationUrlForSource(sourceId, url, registry),
            )
        }
    }

    @Test
    fun isVerificationStepUrlDetectsAllKeywordsAndBandcampLoginSpecialCase() {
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
        for (keyword in keywords) {
            assertTrue(
                "soundcloud keyword=$keyword",
                SourceWebLoginPolicy.isVerificationStepUrl("soundcloud", "https://soundcloud.com/auth/$keyword"),
            )
            assertTrue(
                "bandcamp uppercase keyword=$keyword",
                SourceWebLoginPolicy.isVerificationStepUrl("bandcamp", "https://bandcamp.com/step/${keyword.uppercase(Locale.US)}"),
            )
        }

        assertTrue(SourceWebLoginPolicy.isVerificationStepUrl("bandcamp", "https://bandcamp.com/login?from=home"))
        assertTrue(SourceWebLoginPolicy.isVerificationStepUrl("BANDCAMP", "  https://bandcamp.com/login  "))
        assertFalse(SourceWebLoginPolicy.isVerificationStepUrl("soundcloud", "https://soundcloud.com/login"))
        assertFalse(SourceWebLoginPolicy.isVerificationStepUrl("soundcloud", "https://soundcloud.com/signin"))
        assertFalse(SourceWebLoginPolicy.isVerificationStepUrl("bandcamp", "https://bandcamp.com/discover"))
        assertFalse(SourceWebLoginPolicy.isVerificationStepUrl("bandcamp", ""))
        assertFalse(SourceWebLoginPolicy.isVerificationStepUrl("bandcamp", "   "))
        assertFalse(SourceWebLoginPolicy.isVerificationStepUrl("bandcamp", null))
    }
}
