package top.izuna.foliamajor.android

import android.content.Intent
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import top.izuna.foliamajor.android.local.AndroidLocalLibraryHelper
import java.io.File
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong

class IncomingIntentParserTest {

    private fun resolveManifestFile(): File {
        val candidates = listOf(
            File("src/main/AndroidManifest.xml"),
            File("app/src/main/AndroidManifest.xml"),
            File("android/app/src/main/AndroidManifest.xml"),
        )
        return candidates.firstOrNull { it.isFile }
            ?: error("Could not locate AndroidManifest.xml from ${File(".").absolutePath}")
    }

    @Test
    fun manifestDeclaresDeepLinkAudioViewAndPreservesOAuthAndShareFilters() {
        val manifest = resolveManifestFile().readText()
        assertTrue(manifest.contains("android:scheme=\"folia\""))
        assertTrue(manifest.contains("android:host=\"auth\""))
        assertTrue(manifest.contains("android:pathPrefix=\"/soundcloud/callback\""))
        assertTrue(manifest.contains("android:host=\"search\""))
        assertTrue(manifest.contains("android:host=\"play\""))
        assertTrue(manifest.contains("android:host=\"open\""))
        assertTrue(manifest.contains("android:mimeType=\"audio/*\""))
        assertTrue(manifest.contains("android.intent.action.SEND"))
        assertTrue(manifest.contains("uiMode"))
    }

    @Test
    fun ignoresHistoryFlagAndLauncherMainIntents() {
        val historyIntent = IncomingIntentParser.parse(
            IncomingIntentInput(
                action = Intent.ACTION_VIEW,
                dataUri = "folia://search?q=yonezu",
                flags = Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY,
            ),
        )
        assertTrue(historyIntent is ParsedIncomingIntent.Ignored)

        val launcherIntent = IncomingIntentParser.parse(
            IncomingIntentInput(
                action = Intent.ACTION_MAIN,
                dataUri = null,
            ),
        )
        assertTrue(launcherIntent is ParsedIncomingIntent.Ignored)
    }

    @Test
    fun prioritizesSoundCloudOAuthCallbackAndVerificationLinksFirst() {
        val callbackUrl = "folia://auth/soundcloud/callback?code=abc123&state=xyz"
        val oauth = IncomingIntentParser.parse(
            IncomingIntentInput(
                action = Intent.ACTION_VIEW,
                dataUri = callbackUrl,
                expectedOAuthRedirectUri = "folia://auth/soundcloud/callback",
            ),
        )
        assertTrue(oauth is ParsedIncomingIntent.OAuthCallback)
        assertEquals(callbackUrl, (oauth as ParsedIncomingIntent.OAuthCallback).rawUrl)

        val bandcampVerify = IncomingIntentParser.parse(
            IncomingIntentInput(
                action = Intent.ACTION_SEND,
                mimeType = "text/plain",
                extraText = "Verify login: https://bandcamp.com/login_verify?token=tok_123",
            ),
        )
        assertTrue(bandcampVerify is ParsedIncomingIntent.VerificationLink)
        val verified = (bandcampVerify as ParsedIncomingIntent.VerificationLink).detected
        assertEquals("bandcamp", verified.sourceId)
        assertEquals("https://bandcamp.com/login_verify?token=tok_123", verified.url)
    }

    @Test
    fun parsesFoliaDeepLinksAndRejectsUnsupportedRoutes() {
        val search = IncomingIntentParser.parse(
            IncomingIntentInput(
                action = Intent.ACTION_VIEW,
                dataUri = "folia://search?q=YOASOBI%20Idol",
            ),
        )
        assertTrue(search is ParsedIncomingIntent.ExternalIntent)
        val searchPayload = (search as ParsedIncomingIntent.ExternalIntent).payload
        assertEquals("deeplink", searchPayload.kind)
        assertEquals("search", searchPayload.route)
        assertEquals("YOASOBI Idol", searchPayload.query)

        val play = IncomingIntentParser.parse(
            IncomingIntentInput(
                action = Intent.ACTION_VIEW,
                dataUri = "folia://play?source=netease&id=186016",
            ),
        )
        val playPayload = (play as ParsedIncomingIntent.ExternalIntent).payload
        assertEquals("deeplink", playPayload.kind)
        assertEquals("play", playPayload.route)
        assertEquals("netease", playPayload.sourceId)
        assertEquals("186016", playPayload.trackId)

        val open = IncomingIntentParser.parse(
            IncomingIntentInput(
                action = Intent.ACTION_VIEW,
                dataUri = "folia://open/player",
            ),
        )
        val openPayload = (open as ParsedIncomingIntent.ExternalIntent).payload
        assertEquals("deeplink", openPayload.kind)
        assertEquals("open", openPayload.route)
        assertEquals("player", openPayload.target)

        val unknownRoute = IncomingIntentParser.parse(
            IncomingIntentInput(
                action = Intent.ACTION_VIEW,
                dataUri = "folia://unknown-route?foo=bar",
            ),
        )
        val unsupportedPayload = (unknownRoute as ParsedIncomingIntent.ExternalIntent).payload
        assertEquals("unsupported", unsupportedPayload.kind)
        assertEquals("unsupported_deeplink", unsupportedPayload.reason)
    }

    @Test
    fun parsesExternalAudioViewIntentsAndGenericShareIntents() {
        val audioUri = "content://com.android.providers.downloads.documents/document/42"
        val audio = IncomingIntentParser.parse(
            IncomingIntentInput(
                action = Intent.ACTION_VIEW,
                dataUri = audioUri,
                mimeType = "audio/flac",
                displayName = "01 - Night Dancer.flac",
            ),
        )
        val audioPayload = (audio as ParsedIncomingIntent.ExternalIntent).payload
        assertEquals("audio", audioPayload.kind)
        assertEquals(audioUri, audioPayload.audioUri)
        assertEquals("audio/flac", audioPayload.mimeType)
        assertEquals("01 - Night Dancer.flac", audioPayload.displayName)
        assertEquals(
            AndroidLocalLibraryHelper.buildExternalAudioMediaUrl(audioUri),
            audioPayload.audioProxyUrl,
        )

        val share = IncomingIntentParser.parse(
            IncomingIntentInput(
                action = Intent.ACTION_SEND,
                mimeType = "text/plain",
                extraText = "Check out this song https://music.163.com/song?id=186016",
                extraSubject = "Night Song",
            ),
        )
        val sharePayload = (share as ParsedIncomingIntent.ExternalIntent).payload
        assertEquals("share", sharePayload.kind)
        assertEquals("https://music.163.com/song?id=186016", sharePayload.url)
        assertEquals("Night Song", sharePayload.subject)

        val emptyShare = IncomingIntentParser.parse(
            IncomingIntentInput(
                action = Intent.ACTION_SEND,
                mimeType = "text/plain",
                extraText = "   ",
            ),
        )
        val emptyPayload = (emptyShare as ParsedIncomingIntent.ExternalIntent).payload
        assertEquals("unsupported", emptyPayload.kind)
        assertEquals("empty_share", emptyPayload.reason)
    }

    @Test
    fun coordinatorStagesColdStartExternalIntentAndConsumesExactlyOnce() {
        val coordinator = MainActivityPendingHandoffCoordinator(
            intentState = MainActivityIntentState(),
        )
        val seq = AtomicLong(0L)
        val clearedCount = AtomicInteger(0)
        val delivered = mutableListOf<ExternalIntentPayload>()

        val input = IncomingIntentInput(
            action = Intent.ACTION_VIEW,
            dataUri = "folia://search?q=coldstart",
        )

        // Before WebView is ready: staged and not delivered immediately.
        coordinator.handleIncomingIntent(
            input = input,
            isPluginReady = false,
            isWebViewLoaded = false,
            nextSeq = { seq.incrementAndGet() },
            onClearConsumedIntent = { clearedCount.incrementAndGet() },
            onDeliverOAuthImmediately = {},
            onDeliverVerificationImmediately = {},
            onDeliverExternalIntentImmediately = { delivered.add(it) },
        )
        assertEquals(1, clearedCount.get())
        assertTrue(delivered.isEmpty())

        // Duplicate intent is ignored (still clears consumed intent).
        coordinator.handleIncomingIntent(
            input = input,
            isPluginReady = true,
            isWebViewLoaded = true,
            nextSeq = { seq.incrementAndGet() },
            onClearConsumedIntent = { clearedCount.incrementAndGet() },
            onDeliverOAuthImmediately = {},
            onDeliverVerificationImmediately = {},
            onDeliverExternalIntentImmediately = { delivered.add(it) },
        )
        assertEquals(2, clearedCount.get())
        assertTrue(delivered.isEmpty())

        // Cold-start consume returns the staged payload once and clears it.
        val consumed = coordinator.consumePendingExternalIntent()
        assertNotNull(consumed)
        assertEquals("coldstart", consumed?.query)
        assertEquals(1L, consumed?.seq)
        assertNull(coordinator.consumePendingExternalIntent())

        coordinator.flushPendingExternalIntentIfReady(
            isPluginReady = true,
            isWebViewLoaded = true,
            onDeliver = { delivered.add(it) },
        )
        assertTrue(delivered.isEmpty())
    }
}
