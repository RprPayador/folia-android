package top.izuna.foliamajor.android

import android.content.Intent
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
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
        assertTrue(manifest.contains("android.intent.action.SEND_MULTIPLE"))
        assertTrue(manifest.contains("uiMode"))
        assertFalse(
            "Manifest must not declare file:// scheme for external audio intents",
            manifest.contains("android:scheme=\"file\""),
        )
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
    fun parsesPlayDeepLinkTrackIdCaseInsensitivelyAndRespectsIdPriority() {
        val camelCase = IncomingIntentParser.parse(
            IncomingIntentInput(
                action = Intent.ACTION_VIEW,
                dataUri = "folia://play?source=netease&trackId=186016",
            ),
        )
        val camelPayload = (camelCase as ParsedIncomingIntent.ExternalIntent).payload
        assertEquals("deeplink", camelPayload.kind)
        assertEquals("play", camelPayload.route)
        assertEquals("netease", camelPayload.sourceId)
        assertEquals("186016", camelPayload.trackId)

        val lowerCase = IncomingIntentParser.parse(
            IncomingIntentInput(
                action = Intent.ACTION_VIEW,
                dataUri = "folia://play?trackid=netease:186016",
            ),
        )
        val lowerPayload = (lowerCase as ParsedIncomingIntent.ExternalIntent).payload
        assertEquals("play", lowerPayload.route)
        assertNull(lowerPayload.sourceId)
        assertEquals("netease:186016", lowerPayload.trackId)

        val upperCase = IncomingIntentParser.parse(
            IncomingIntentInput(
                action = Intent.ACTION_VIEW,
                dataUri = "folia://play?TRACKID=186016",
            ),
        )
        val upperPayload = (upperCase as ParsedIncomingIntent.ExternalIntent).payload
        assertEquals("play", upperPayload.route)
        assertEquals("186016", upperPayload.trackId)

        val idTakesPriority = IncomingIntentParser.parse(
            IncomingIntentInput(
                action = Intent.ACTION_VIEW,
                dataUri = "folia://play?source=netease&id=111&trackId=222",
            ),
        )
        val priorityPayload = (idTakesPriority as ParsedIncomingIntent.ExternalIntent).payload
        assertEquals("111", priorityPayload.trackId)

        val blankIdFallsBackToTrackId = IncomingIntentParser.parse(
            IncomingIntentInput(
                action = Intent.ACTION_VIEW,
                dataUri = "folia://play?source=netease&id=%20%20&trackId=222",
            ),
        )
        val fallbackPayload = (blankIdFallsBackToTrackId as ParsedIncomingIntent.ExternalIntent).payload
        assertEquals("222", fallbackPayload.trackId)

        val encodedAndPadded = IncomingIntentParser.parse(
            IncomingIntentInput(
                action = Intent.ACTION_VIEW,
                dataUri = "folia://play?trackId=%20netease%3A186016%20",
            ),
        )
        val encodedPayload = (encodedAndPadded as ParsedIncomingIntent.ExternalIntent).payload
        assertEquals("netease:186016", encodedPayload.trackId)

        val blankTrackId = IncomingIntentParser.parse(
            IncomingIntentInput(
                action = Intent.ACTION_VIEW,
                dataUri = "folia://play?trackId=%20%20",
            ),
        )
        val blankPayload = (blankTrackId as ParsedIncomingIntent.ExternalIntent).payload
        assertNull(blankPayload.trackId)
    }

    @Test
    fun parsesExternalAudioViewIntentsAndGenericShareIntents() {
        val stagedUri = "folia-external-audio://staged/0123456789abcdef0123456789abcdef"
        val audio = IncomingIntentParser.parse(
            IncomingIntentInput(
                action = Intent.ACTION_VIEW,
                dataUri = stagedUri,
                mimeType = "audio/flac",
                displayName = "01 - Night Dancer.flac",
                stagedAudioItems = listOf(
                    ExternalAudioIntentItem(
                        audioUri = stagedUri,
                        audioProxyUrl = AndroidLocalLibraryHelper.buildExternalAudioMediaUrl(stagedUri),
                        mimeType = "audio/flac",
                        displayName = "01 - Night Dancer.flac",
                        durationMs = 215_000L,
                        fileSize = 42_000_000L,
                        title = "Night Dancer",
                        artist = "imase",
                        album = "POP CUBE",
                        hasEmbeddedCover = true,
                    ),
                ),
            ),
        )
        val audioPayload = (audio as ParsedIncomingIntent.ExternalIntent).payload
        assertEquals("audio", audioPayload.kind)
        assertEquals(stagedUri, audioPayload.audioUri)
        assertEquals("audio/flac", audioPayload.mimeType)
        assertEquals("01 - Night Dancer.flac", audioPayload.displayName)
        assertEquals(215_000L, audioPayload.durationMs)
        assertEquals(42_000_000L, audioPayload.fileSize)
        assertEquals("Night Dancer", audioPayload.title)
        assertEquals("imase", audioPayload.artist)
        assertEquals("POP CUBE", audioPayload.album)
        assertEquals(true, audioPayload.hasEmbeddedCover)
        assertEquals(1, audioPayload.audioItems?.size)
        assertEquals(
            AndroidLocalLibraryHelper.buildExternalAudioMediaUrl(stagedUri),
            audioPayload.audioProxyUrl,
        )

        // file:// URI must be rejected with invalid_audio_uri.
        val fileAudio = IncomingIntentParser.parse(
            IncomingIntentInput(
                action = Intent.ACTION_VIEW,
                dataUri = "file:///sdcard/Music/secret.mp3",
                mimeType = "audio/mpeg",
            ),
        )
        val filePayload = (fileAudio as ParsedIncomingIntent.ExternalIntent).payload
        assertEquals("unsupported", filePayload.kind)
        assertEquals("invalid_audio_uri", filePayload.reason)

        // ACTION_SEND audio/* single share.
        val sendAudio = IncomingIntentParser.parse(
            IncomingIntentInput(
                action = Intent.ACTION_SEND,
                mimeType = "audio/mpeg",
                stagedAudioItems = listOf(
                    ExternalAudioIntentItem(
                        audioUri = stagedUri,
                        audioProxyUrl = AndroidLocalLibraryHelper.buildExternalAudioMediaUrl(stagedUri),
                        mimeType = "audio/mpeg",
                        displayName = "shared.mp3",
                        durationMs = 180_000L,
                        fileSize = 5_000_000L,
                        title = "Shared Track",
                        artist = "Shared Artist",
                        album = "Shared Album",
                        hasEmbeddedCover = false,
                    ),
                ),
            ),
        )
        val sendAudioPayload = (sendAudio as ParsedIncomingIntent.ExternalIntent).payload
        assertEquals("audio", sendAudioPayload.kind)
        assertEquals(stagedUri, sendAudioPayload.audioUri)
        assertEquals("Shared Track", sendAudioPayload.title)
        assertEquals(180_000L, sendAudioPayload.durationMs)
        assertEquals(false, sendAudioPayload.hasEmbeddedCover)
        assertEquals(1, sendAudioPayload.audioItems?.size)

        // ACTION_SEND_MULTIPLE audio/* multi-track share.
        val stagedUri2 = "folia-external-audio://staged/fedcba9876543210fedcba9876543210"
        val sendMulti = IncomingIntentParser.parse(
            IncomingIntentInput(
                action = Intent.ACTION_SEND_MULTIPLE,
                mimeType = "audio/*",
                stagedAudioItems = listOf(
                    ExternalAudioIntentItem(
                        audioUri = stagedUri,
                        audioProxyUrl = AndroidLocalLibraryHelper.buildExternalAudioMediaUrl(stagedUri),
                        mimeType = "audio/flac",
                        displayName = "01.flac",
                        title = "Track 1",
                    ),
                    ExternalAudioIntentItem(
                        audioUri = stagedUri2,
                        audioProxyUrl = AndroidLocalLibraryHelper.buildExternalAudioMediaUrl(stagedUri2),
                        mimeType = "audio/mpeg",
                        displayName = "02.mp3",
                        title = "Track 2",
                    ),
                ),
                skippedAudioCount = 1,
            ),
        )
        val sendMultiPayload = (sendMulti as ParsedIncomingIntent.ExternalIntent).payload
        assertEquals("audio", sendMultiPayload.kind)
        assertEquals(stagedUri, sendMultiPayload.audioUri)
        assertEquals(2, sendMultiPayload.audioItems?.size)
        assertEquals("Track 2", sendMultiPayload.audioItems?.get(1)?.title)
        assertEquals(1, sendMultiPayload.skippedCount)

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

        // Un-cleared launch intent during Activity recreation (savedInstanceState != null) is ignored and cleared.
        coordinator.handleIncomingIntent(
            input = input,
            isPluginReady = true,
            isWebViewLoaded = true,
            nextSeq = { seq.incrementAndGet() },
            onClearConsumedIntent = { clearedCount.incrementAndGet() },
            onDeliverOAuthImmediately = {},
            onDeliverVerificationImmediately = {},
            onDeliverExternalIntentImmediately = { delivered.add(it) },
            isRestoredFromSavedState = true,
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

        // Subsequent genuinely new trigger of the same static deep link succeeds immediately.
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
        assertEquals(3, clearedCount.get())
        assertEquals(1, delivered.size)
        assertEquals("coldstart", delivered[0].query)
        assertTrue(delivered[0].seq > 1L)
    }

    @Test
    fun coordinatorAllowsRepeatedDeepLinkAndShareWhileBlockingOAuthAndVerificationReplay() {
        val coordinator = MainActivityPendingHandoffCoordinator(
            intentState = MainActivityIntentState(),
        )
        val seq = AtomicLong(0L)
        val clearedCount = AtomicInteger(0)
        val deliveredOAuth = mutableListOf<String>()
        val deliveredVerification = mutableListOf<String>()
        val deliveredExternal = mutableListOf<ExternalIntentPayload>()

        fun send(input: IncomingIntentInput) {
            coordinator.handleIncomingIntent(
                input = input,
                isPluginReady = true,
                isWebViewLoaded = true,
                nextSeq = { seq.incrementAndGet() },
                onClearConsumedIntent = { clearedCount.incrementAndGet() },
                onDeliverOAuthImmediately = { deliveredOAuth.add(it) },
                onDeliverVerificationImmediately = { deliveredVerification.add(it.url) },
                onDeliverExternalIntentImmediately = { deliveredExternal.add(it) },
            )
        }

        val deepLink = IncomingIntentInput(
            action = Intent.ACTION_VIEW,
            dataUri = "folia://play",
        )
        send(deepLink)
        send(deepLink)
        assertEquals(2, deliveredExternal.size)
        assertEquals("deeplink", deliveredExternal[0].kind)
        assertEquals("deeplink", deliveredExternal[1].kind)

        val share = IncomingIntentInput(
            action = Intent.ACTION_SEND,
            mimeType = "text/plain",
            extraText = "Listen https://music.163.com/song?id=186016",
        )
        send(share)
        send(share)
        assertEquals(4, deliveredExternal.size)
        assertEquals("share", deliveredExternal[2].kind)
        assertEquals("share", deliveredExternal[3].kind)

        val oauth = IncomingIntentInput(
            action = Intent.ACTION_VIEW,
            dataUri = "folia://auth/soundcloud/callback?code=c1&state=s1",
            expectedOAuthRedirectUri = "folia://auth/soundcloud/callback",
        )
        send(oauth)
        send(oauth)
        assertEquals(1, deliveredOAuth.size)

        val verify = IncomingIntentInput(
            action = Intent.ACTION_SEND,
            mimeType = "text/plain",
            extraText = "Verify: https://bandcamp.com/login_verify?token=tok_repeat",
        )
        send(verify)
        send(verify)
        assertEquals(1, deliveredVerification.size)
        assertEquals(8, clearedCount.get())
    }

    @Test
    fun resolvesOpaqueContentUriViaMimeFallbackAndSafelyIgnoresNonAudioOrResolverErrors() {
        val opaqueUri = "content://media/external/audio/media/42"
        val opaqueInput = ExternalAudioIntentExtractInput(
            action = IncomingIntentParser.ACTION_VIEW,
            mimeType = null,
            dataUri = ExternalAudioUriCandidate(
                rawUri = opaqueUri,
                scheme = "content",
                lastPathSegment = "42",
            ),
        )

        // Without MIME fallback, IncomingIntentParser silently ignores opaque content:// URIs.
        val ignoredWithoutFallback = IncomingIntentParser.parse(
            IncomingIntentInput(
                action = Intent.ACTION_VIEW,
                dataUri = opaqueUri,
                mimeType = null,
            ),
        )
        assertTrue(ignoredWithoutFallback is ParsedIncomingIntent.Ignored)

        // With mimeTypeResolver returning audio/flac (with parameters & uppercase), candidate is recognized
        // and normalized audio/flac MIME is forwarded to IncomingIntentParser.
        val extractedAudio = MainActivityExternalAudioCoordinator.extractCandidateIntent(
            input = opaqueInput,
            mimeTypeResolver = { " AUDIO/FLAC; charset=binary " },
        )
        assertNotNull(extractedAudio)
        assertEquals(listOf(opaqueUri), extractedAudio?.candidateUris)
        assertEquals("audio/flac", extractedAudio?.resolvedMimeType)

        val parsedAudio = IncomingIntentParser.parse(
            IncomingIntentInput(
                action = Intent.ACTION_VIEW,
                dataUri = extractedAudio?.candidateUris?.firstOrNull(),
                mimeType = extractedAudio?.resolvedMimeType,
            ),
        )
        assertTrue(parsedAudio is ParsedIncomingIntent.ExternalIntent)
        val audioPayload = (parsedAudio as ParsedIncomingIntent.ExternalIntent).payload
        assertEquals(IncomingIntentParser.KIND_AUDIO, audioPayload.kind)
        assertEquals(opaqueUri, audioPayload.audioUri)
        assertEquals("audio/flac", audioPayload.mimeType)

        // Non-audio MIME, null, SecurityException, and IllegalArgumentException must all degrade to null / Ignored.
        assertNull(
            MainActivityExternalAudioCoordinator.extractCandidateIntent(
                input = opaqueInput,
                mimeTypeResolver = { "image/jpeg" },
            ),
        )
        assertNull(
            MainActivityExternalAudioCoordinator.extractCandidateIntent(
                input = opaqueInput,
                mimeTypeResolver = { null },
            ),
        )
        assertNull(
            MainActivityExternalAudioCoordinator.extractCandidateIntent(
                input = opaqueInput,
                mimeTypeResolver = { throw SecurityException("Permission denial") },
            ),
        )
        assertNull(
            MainActivityExternalAudioCoordinator.extractCandidateIntent(
                input = opaqueInput,
                mimeTypeResolver = { throw IllegalArgumentException("Unknown URI") },
            ),
        )

        // file:// URI must never invoke mimeTypeResolver, and file:// audio remains rejected as invalid_audio_uri.
        val fileResolverCalls = AtomicInteger(0)
        val fileOpaque = MainActivityExternalAudioCoordinator.extractCandidateIntent(
            input = ExternalAudioIntentExtractInput(
                action = IncomingIntentParser.ACTION_VIEW,
                mimeType = null,
                dataUri = ExternalAudioUriCandidate(
                    rawUri = "file:///sdcard/Music/42",
                    scheme = "file",
                    lastPathSegment = "42",
                ),
            ),
            mimeTypeResolver = {
                fileResolverCalls.incrementAndGet()
                "audio/flac"
            },
        )
        assertNull(fileOpaque)
        assertEquals(0, fileResolverCalls.get())
    }

    @Test
    fun manifestDeclaresMediaPlayFromSearchAndParserExtractsVoiceSearchPayload() {
        val manifest = resolveManifestFile().readText()
        assertTrue(
            "AndroidManifest.xml must declare android.media.action.MEDIA_PLAY_FROM_SEARCH on MainActivity",
            manifest.contains("android.media.action.MEDIA_PLAY_FROM_SEARCH"),
        )

        val parsed = IncomingIntentParser.parse(
            IncomingIntentInput(
                action = IncomingIntentParser.ACTION_MEDIA_PLAY_FROM_SEARCH,
                searchQuery = "  Play Clair de Lune  ",
                mediaFocus = "vnd.android.cursor.item/audio",
                mediaTitle = "Clair de Lune",
                mediaArtist = "Debussy",
                mediaAlbum = "Suite bergamasque",
            ),
        )
        assertTrue(parsed is ParsedIncomingIntent.ExternalIntent)
        val payload = (parsed as ParsedIncomingIntent.ExternalIntent).payload
        assertEquals(IncomingIntentParser.KIND_VOICE_SEARCH, payload.kind)
        assertEquals("Play Clair de Lune", payload.query)
        assertEquals("vnd.android.cursor.item/audio", payload.mediaFocus)
        assertEquals("Clair de Lune", payload.title)
        assertEquals("Debussy", payload.artist)
        assertEquals("Suite bergamasque", payload.album)

        // Blank query falls back to structured title/artist and oversized fields are bounded to 512 chars.
        val oversized = "x".repeat(700)
        val fallbackParsed = IncomingIntentParser.parse(
            IncomingIntentInput(
                action = IncomingIntentParser.ACTION_MEDIA_PLAY_FROM_SEARCH,
                searchQuery = "   ",
                mediaTitle = oversized,
            ),
        )
        val fallbackPayload = (fallbackParsed as ParsedIncomingIntent.ExternalIntent).payload
        assertEquals(IncomingIntentParser.KIND_VOICE_SEARCH, fallbackPayload.kind)
        assertEquals(512, fallbackPayload.query?.length)
        assertEquals(512, fallbackPayload.title?.length)
    }

    @Test
    fun handlesLenientDeepLinksAndContentUriFallbacksWhileRejectingControlChars() {
        val parseView = { uri: String -> IncomingIntentParser.parse(IncomingIntentInput(Intent.ACTION_VIEW, dataUri = uri)) }
        val search = (parseView("folia://search?q=周杰伦 晴天 [Live]") as ParsedIncomingIntent.ExternalIntent).payload
        assertEquals(IncomingIntentParser.KIND_DEEPLINK, search.kind)
        assertEquals("search", search.route)
        assertEquals("周杰伦 晴天 [Live]", search.query)

        val play = (parseView("folia://play?source=local&id=track [01] 晴天") as ParsedIncomingIntent.ExternalIntent).payload
        assertEquals("track [01] 晴天", play.trackId)

        val open = (parseView("folia://open/我的 歌单 [FLAC]") as ParsedIncomingIntent.ExternalIntent).payload
        assertEquals("我的 歌单 [flac]", open.target)

        assertTrue(parseView("folia://auth/soundcloud/callback?code=a b") is ParsedIncomingIntent.Ignored)
        val unknown = (parseView("folia://unknown-host?q=周杰伦 晴天") as ParsedIncomingIntent.ExternalIntent).payload
        assertEquals("unsupported_deeplink", unknown.reason)
        assertTrue(parseView("folia://search?q=bad\r\ninject") is ParsedIncomingIntent.Ignored)
        assertTrue(parseView("folia://search?q=bad\u0000null") is ParsedIncomingIntent.Ignored)

        val viewUri = "content://com.example.files/external/[FLAC] 周杰伦 - 晴天 (Live).flac"
        val viewInput = IncomingIntentInput(Intent.ACTION_VIEW, dataUri = viewUri, mimeType = "application/octet-stream")
        val viewPayload = (IncomingIntentParser.parse(viewInput) as ParsedIncomingIntent.ExternalIntent).payload
        assertEquals(IncomingIntentParser.KIND_AUDIO, viewPayload.kind)
        assertEquals("[FLAC] 周杰伦 - 晴天 (Live).flac", viewPayload.displayName)

        val sendUri = "content://com.tencent.mm.external.fileprovider/attachment/01 + Track [Hi-Res].mp3"
        val sendInput = IncomingIntentInput(Intent.ACTION_SEND, mimeType = "application/octet-stream", extraStreamUris = listOf(sendUri))
        val sendPayload = (IncomingIntentParser.parse(sendInput) as ParsedIncomingIntent.ExternalIntent).payload
        assertEquals("01 + Track [Hi-Res].mp3", sendPayload.displayName)

        val multiInput = IncomingIntentInput(
            action = Intent.ACTION_SEND_MULTIPLE,
            mimeType = "audio/*",
            extraStreamUris = listOf(viewUri, sendUri, "content://com.example.files/external/%2e%2e/secret.mp3"),
        )
        val multiPayload = (IncomingIntentParser.parse(multiInput) as ParsedIncomingIntent.ExternalIntent).payload
        assertEquals(2, multiPayload.audioItems?.size)
        assertEquals(1, multiPayload.skippedCount)
    }
}
