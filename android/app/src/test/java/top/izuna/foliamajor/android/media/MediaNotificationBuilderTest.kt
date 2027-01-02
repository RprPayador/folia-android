package top.izuna.foliamajor.android.media

import android.content.ComponentName
import android.content.ContextWrapper
import android.content.Intent
import android.os.Build
import android.support.v4.media.session.PlaybackStateCompat
import android.view.KeyEvent
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

// MediaNotificationBuilder 的独立轻量 JVM 单元测试，覆盖通知重发、持续状态、投递模式、元数据与播放状态构建。

class MediaNotificationBuilderTest {

    @Test
    fun repostOngoingAndForegroundMandatoryPoliciesMatchContract() {
        val keyA = MediaNotificationVisualKey(
            title = "Song A",
            artist = "Artist",
            album = "Album",
            coverUrl = "https://p1.music.126.net/a.jpg",
            artworkIdentity = 1,
            isPlaying = true,
            hasDuration = true,
            ongoing = true,
        )
        val keyB = keyA.copy(title = "Song B")

        assertFalse(MediaNotificationBuilder.shouldRepostNotification(isForeground = true, previousKey = keyA, nextKey = keyA, force = false))
        assertTrue(MediaNotificationBuilder.shouldRepostNotification(isForeground = true, previousKey = keyA, nextKey = keyB, force = false))
        assertTrue(MediaNotificationBuilder.shouldRepostNotification(isForeground = false, previousKey = keyA, nextKey = keyA, force = false))
        assertTrue(MediaNotificationBuilder.shouldRepostNotification(isForeground = true, previousKey = keyA, nextKey = keyA, force = true))

        assertTrue(MediaNotificationBuilder.resolveEffectiveOngoing(isPlaying = false, nowElapsedMs = 1000L, transitionGraceUntilMs = 2000L))
        assertFalse(MediaNotificationBuilder.resolveEffectiveOngoing(isPlaying = false, nowElapsedMs = 2000L, transitionGraceUntilMs = 2000L))
        assertTrue(MediaNotificationBuilder.resolveEffectiveOngoing(isPlaying = false, nowElapsedMs = 3000L, transitionGraceUntilMs = 2000L, isBuffering = true))

        assertFalse(MediaNotificationBuilder.isForegroundPromotionMandatory(isPlaying = false, pendingForegroundStart = false, force = true, isBuffering = false))
        assertTrue(MediaNotificationBuilder.isForegroundPromotionMandatory(isPlaying = true, pendingForegroundStart = false, force = false, isBuffering = false))
        assertTrue(MediaNotificationBuilder.isForegroundPromotionMandatory(isPlaying = false, pendingForegroundStart = true, force = false, isBuffering = false))
        assertTrue(MediaNotificationBuilder.isForegroundPromotionMandatory(isPlaying = false, pendingForegroundStart = false, force = false, isBuffering = true))
    }

    @Test
    fun actionDeliveryModeRespectsApiLevelAndForegroundState() {
        val api26 = { Build.VERSION_CODES.O }
        val api24 = { Build.VERSION_CODES.N }

        assertEquals(
            NotificationActionDeliveryMode.FOREGROUND_SERVICE,
            MediaNotificationBuilder.resolveNotificationActionDeliveryMode(MediaPlaybackService.ACTION_PLAY, isForeground = false, sdkIntProvider = api26),
        )
        assertEquals(
            NotificationActionDeliveryMode.SERVICE,
            MediaNotificationBuilder.resolveNotificationActionDeliveryMode(MediaPlaybackService.ACTION_PLAY, isForeground = false, sdkIntProvider = api24),
        )
        assertEquals(
            NotificationActionDeliveryMode.BROADCAST,
            MediaNotificationBuilder.resolveNotificationActionDeliveryMode(MediaPlaybackService.ACTION_NEXT, isForeground = true, sdkIntProvider = api26),
        )
        assertEquals(
            NotificationActionDeliveryMode.FOREGROUND_SERVICE,
            MediaNotificationBuilder.resolveNotificationActionDeliveryMode(MediaPlaybackService.ACTION_NEXT, isForeground = false, sdkIntProvider = api26),
        )
        assertEquals(
            NotificationActionDeliveryMode.BROADCAST,
            MediaNotificationBuilder.resolveNotificationActionDeliveryMode(MediaPlaybackService.ACTION_PAUSE, isForeground = false, sdkIntProvider = api26),
        )
        assertEquals(
            NotificationActionDeliveryMode.BROADCAST,
            MediaNotificationBuilder.resolveNotificationActionDeliveryMode(MediaPlaybackService.ACTION_CLOSE, isForeground = false, sdkIntProvider = api26),
        )
    }

    @Test
    fun buildMediaMetadataIncludesArtworkUrisAndFallbackSubtitle() {
        val spec = MediaNotificationBuilder.buildMediaMetadataSpec(
            title = "Track Title",
            artist = "",
            album = "Album Name",
            durationMs = 180_000L,
            hasArtwork = true,
            mediaId = "track-42",
            artworkUri = "content://top.izuna.foliamajor.android.fileprovider/media_artwork/cover.jpg",
        )
        assertEquals("Track Title", spec.title)
        assertEquals("Track Title", spec.displayTitle)
        assertEquals("Album Name", spec.displaySubtitle)
        assertEquals("track-42", spec.mediaId)
        assertEquals(180_000L, spec.durationMs)
        assertTrue(spec.hasArtwork)
        assertTrue(spec.hasArt)
        assertEquals("content://top.izuna.foliamajor.android.fileprovider/media_artwork/cover.jpg", spec.artworkUri)

        val metadata = MediaNotificationBuilder.buildMediaMetadata(spec, artwork = null)
        assertNotNull(metadata)
    }

    @Test
    fun buildPlaybackStateSetsActiveQueueItemIdAndVoiceSearchCapability() {
        val playing = MediaNotificationBuilder.buildPlaybackState(
            isPlaying = true,
            isBuffering = false,
            positionMs = 45_000L,
            updateTimeMs = 99_000L,
            activeQueueItemId = 3L,
            closeLabel = "Close",
        )
        assertEquals(PlaybackStateCompat.STATE_PLAYING, playing.state)
        assertEquals(45_000L, playing.position)
        assertEquals(1.0f, playing.playbackSpeed, 0.001f)
        assertEquals(3L, playing.activeQueueItemId)
        assertTrue((playing.actions and PlaybackStateCompat.ACTION_PLAY_FROM_SEARCH) != 0L)
        assertEquals(1, playing.customActions.size)
        assertEquals(MediaPlaybackService.CUSTOM_ACTION_CLOSE, playing.customActions[0].action)

        val buffering = MediaNotificationBuilder.buildPlaybackState(
            isPlaying = false,
            isBuffering = true,
            positionMs = 12_000L,
            updateTimeMs = 100_000L,
            activeQueueItemId = 1L,
            closeLabel = "Close",
        )
        assertEquals(PlaybackStateCompat.STATE_BUFFERING, buffering.state)
        assertEquals(0.0f, buffering.playbackSpeed, 0.001f)

        val cleared = MediaNotificationBuilder.buildClearedPlaybackState(updateTimeMs = 101_000L)
        assertEquals(PlaybackStateCompat.STATE_NONE, cleared.state)
        assertEquals(0L, cleared.actions)
    }

    @Test
    fun buildBalFallbackSpecAndNotificationLayoutSpecMatchExpectedStructure() {
        val track = RecentPlaybackTrack(
            mediaId = "id-2",
            title = "Matched Song",
            artist = "Artist",
            album = "Album",
        )
        val snapshot = RecentPlaybackSnapshot(
            recentTrack = RecentPlaybackTrack(mediaId = "id-1", title = "Recent Song", artist = "A", album = "B"),
            queue = listOf(track),
            updatedAtMs = 1L,
        )
        val balSpec = MediaNotificationBuilder.buildBalResumeFallbackNotificationSpec(
            pending = PendingResumeCommand(action = "playFromMediaId", mediaId = "id-2", requestedAtElapsedMs = 10L),
            snapshot = snapshot,
            fallbackTitle = "Folia",
            prompt = "Tap to resume",
            playLabel = "Play",
            hasResumePendingIntent = false,
        )
        assertEquals("Matched Song", balSpec.title)
        assertFalse(balSpec.hasContentIntent)
        assertFalse(balSpec.hasPlayAction)
        assertNull(balSpec.playActionIconRes)

        val balState = MediaNotificationBuilder.buildBalFallbackPlaybackState(
            mediaId = "id-2",
            positionMs = 5_000L,
            updateTimeMs = 20L,
            errorMessage = "Open Folia",
        )
        assertEquals(PlaybackStateCompat.STATE_ERROR, balState.state)
        assertTrue((balState.actions and PlaybackStateCompat.ACTION_PLAY_FROM_SEARCH) != 0L)

        val layout = MediaNotificationBuilder.buildNotificationLayoutSpec(
            isPlaying = true,
            isBuffering = false,
            isForeground = true,
            nowElapsedMs = 500L,
            transitionGraceUntilMs = 0L,
            sdkIntProvider = { Build.VERSION_CODES.O },
            resolveActionLabel = { _, fallback -> fallback },
        )
        assertEquals(listOf("previous", "pause", "next", "close"), layout.actions.map { it.id })
        assertEquals(listOf(0, 1, 2), layout.compactActionIndices)
        assertTrue(layout.ongoing)
        assertNotNull(MediaNotificationBuilder.buildColdStartResumeIntentSpec(" id-2 ").mediaIdExtraValue)
        assertEquals("id-2", MediaNotificationBuilder.buildColdStartResumeIntentSpec(" id-2 ").mediaIdExtraValue)
    }

    @Test
    fun buildColdStartResumeIntentSpecPropagatesAndNormalizesVoiceSearchFields() {
        val longQuery = "a".repeat(VoiceSearchQueryResolver.MAX_QUERY_LENGTH + 40)
        val searchPending = PendingResumeCommand(
            action = "playFromSearch",
            mediaId = null,
            requestedAtElapsedMs = 100L,
            query = "  $longQuery  ",
            mediaFocus = "  vnd.android.cursor.item/audio ",
            searchTitle = " Aruarian Dance ",
            searchArtist = " Nujabes ",
            searchAlbum = " Samurai Champloo ",
        )
        val spec = MediaNotificationBuilder.buildColdStartResumeIntentSpec(searchPending)
        assertEquals(MediaPlaybackService.EXTRA_COLD_START_RESUME_QUERY, spec.queryExtraKey)
        assertEquals("", spec.mediaIdExtraValue)
        assertEquals(VoiceSearchQueryResolver.MAX_QUERY_LENGTH, spec.queryExtraValue?.length)
        assertEquals("vnd.android.cursor.item/audio", spec.mediaFocus)
        assertEquals("Aruarian Dance", spec.searchTitle)
        assertEquals("Nujabes", spec.searchArtist)
        assertEquals("Samurai Champloo", spec.searchAlbum)

        // Blank raw query synthesizes query from structured fields via VoiceSearchQueryResolver
        val structuredOnly = PendingResumeCommand(
            action = "playFromSearch",
            mediaId = null,
            requestedAtElapsedMs = 200L,
            query = "   ",
            mediaFocus = "vnd.android.cursor.item/audio",
            searchTitle = "Clair de Lune",
            searchArtist = "Debussy",
        )
        val structuredSpec = MediaNotificationBuilder.buildColdStartResumeIntentSpec(structuredOnly)
        assertEquals("Clair de Lune Debussy", structuredSpec.queryExtraValue)
        assertEquals("Clair de Lune", structuredSpec.searchTitle)
        assertEquals("Debussy", structuredSpec.searchArtist)

        // Non-search command preserves mediaId and omits search extras
        val mediaIdSpec = MediaNotificationBuilder.buildColdStartResumeIntentSpec(
            PendingResumeCommand(action = "playFromMediaId", mediaId = " netease:42 ", requestedAtElapsedMs = 300L),
        )
        assertEquals("netease:42", mediaIdSpec.mediaIdExtraValue)
        assertNull(mediaIdSpec.queryExtraValue)
        assertNull(mediaIdSpec.searchTitle)
    }

    @Test
    fun buildBalResumeFallbackNotificationSpecPrioritizesVoiceSearchQueryOverRecentTrack() {
        val snapshot = RecentPlaybackSnapshot(
            recentTrack = RecentPlaybackTrack(
                mediaId = "id-old",
                title = "Old Stale Song",
                artist = "Old Artist",
                album = "Old Album",
            ),
            queue = emptyList(),
            updatedAtMs = 1L,
        )

        val querySpec = MediaNotificationBuilder.buildBalResumeFallbackNotificationSpec(
            pending = PendingResumeCommand(
                action = "playFromSearch",
                mediaId = null,
                requestedAtElapsedMs = 10L,
                query = "  Bohemian Rhapsody  ",
                searchTitle = "Bohemian Rhapsody",
                searchArtist = "Queen",
            ),
            snapshot = snapshot,
            fallbackTitle = "Folia",
            prompt = "Tap to resume",
            playLabel = "Play",
            hasResumePendingIntent = true,
        )
        assertEquals("Bohemian Rhapsody", querySpec.title)
        assertTrue(querySpec.hasContentIntent)
        assertTrue(querySpec.hasPlayAction)

        // Structured-only playFromSearch (blank query, non-blank title)
        val structuredSpec = MediaNotificationBuilder.buildBalResumeFallbackNotificationSpec(
            pending = PendingResumeCommand(
                action = "playFromSearch",
                mediaId = null,
                requestedAtElapsedMs = 20L,
                query = null,
                searchTitle = "Nocturne Op. 9",
            ),
            snapshot = snapshot,
            fallbackTitle = "Folia",
            prompt = "Tap to resume",
            playLabel = "Play",
            hasResumePendingIntent = true,
        )
        assertEquals("Nocturne Op. 9", structuredSpec.title)

        // Blank playFromSearch falls back to recentTrack
        val blankSearchSpec = MediaNotificationBuilder.buildBalResumeFallbackNotificationSpec(
            pending = PendingResumeCommand(
                action = "playFromSearch",
                mediaId = null,
                requestedAtElapsedMs = 30L,
                query = "   ",
            ),
            snapshot = snapshot,
            fallbackTitle = "Folia",
            prompt = "Tap to resume",
            playLabel = "Play",
            hasResumePendingIntent = true,
        )
        assertEquals("Old Stale Song", blankSearchSpec.title)

        // BAL fallback PlaybackState accepts query without error
        val balState = MediaNotificationBuilder.buildBalFallbackPlaybackState(
            mediaId = null,
            positionMs = 0L,
            updateTimeMs = 40L,
            errorMessage = "Open Folia",
            query = "Bohemian Rhapsody",
        )
        assertEquals(PlaybackStateCompat.STATE_ERROR, balState.state)
        assertTrue((balState.actions and PlaybackStateCompat.ACTION_PLAY_FROM_SEARCH) != 0L)
    }

    @Test
    fun serviceChannelActionsMapToMediaButtonKeyCodesWithoutTokenAndBroadcastTargetsStaticReceiver() {
        val fakeCtx = object : ContextWrapper(null) {
            override fun getPackageName(): String = "top.izuna.foliamajor.android"
        }
        val builder = MediaNotificationBuilder(
            context = fakeCtx,
            sdkIntProvider = { { Build.VERSION_CODES.O } },
        )

        assertEquals(KeyEvent.KEYCODE_MEDIA_PLAY, MediaNotificationBuilder.resolveMediaButtonKeyCode(MediaPlaybackService.ACTION_PLAY))
        assertEquals(KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE, MediaNotificationBuilder.resolveMediaButtonKeyCode(MediaPlaybackService.ACTION_TOGGLE))
        assertEquals(KeyEvent.KEYCODE_MEDIA_NEXT, MediaNotificationBuilder.resolveMediaButtonKeyCode(MediaPlaybackService.ACTION_NEXT))
        assertEquals(KeyEvent.KEYCODE_MEDIA_PREVIOUS, MediaNotificationBuilder.resolveMediaButtonKeyCode(MediaPlaybackService.ACTION_PREVIOUS))
        assertNull(MediaNotificationBuilder.resolveMediaButtonKeyCode(MediaPlaybackService.ACTION_CLOSE))

        class RecordingIntent : Intent() {
            private var recordedAction: String? = null
            private var recordedPackage: String? = null
            private val stringExtras = LinkedHashMap<String, String?>()
            private val parcelableExtras = LinkedHashMap<String, android.os.Parcelable?>()

            override fun setAction(action: String?): Intent {
                recordedAction = action
                return this
            }

            override fun getAction(): String? = recordedAction

            override fun setPackage(packageName: String?): Intent {
                recordedPackage = packageName
                return this
            }

            override fun getPackage(): String? = recordedPackage

            override fun putExtra(name: String?, value: String?): Intent {
                if (name != null) stringExtras[name] = value
                return this
            }

            override fun getStringExtra(name: String?): String? =
                if (name != null) stringExtras[name] else null

            override fun putExtra(name: String?, value: android.os.Parcelable?): Intent {
                if (name != null) parcelableExtras[name] = value
                return this
            }

            @Suppress("DEPRECATION", "OVERRIDE_DEPRECATION", "UNCHECKED_CAST")
            override fun <T : android.os.Parcelable?> getParcelableExtra(name: String?): T? =
                if (name != null) parcelableExtras[name] as? T else null
        }

        val expectedMappings = listOf(
            MediaPlaybackService.ACTION_PLAY to KeyEvent.KEYCODE_MEDIA_PLAY,
            MediaPlaybackService.ACTION_TOGGLE to KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE,
            MediaPlaybackService.ACTION_NEXT to KeyEvent.KEYCODE_MEDIA_NEXT,
            MediaPlaybackService.ACTION_PREVIOUS to KeyEvent.KEYCODE_MEDIA_PREVIOUS,
        )
        for ((action, expectedKeyCode) in expectedMappings) {
            assertEquals(expectedKeyCode, MediaNotificationBuilder.resolveMediaButtonKeyCode(action))

            val fgIntent = builder.buildForegroundServiceActionIntent(action, intentFactory = { RecordingIntent() })
            assertEquals(Intent.ACTION_MEDIA_BUTTON, fgIntent.action)
            assertNull(fgIntent.getStringExtra(MediaPlaybackService.EXTRA_INTERNAL_COMMAND_TOKEN))
            @Suppress("DEPRECATION")
            assertNotNull(fgIntent.getParcelableExtra<KeyEvent>(Intent.EXTRA_KEY_EVENT))

            val svcIntent = builder.buildServiceActionIntent(action, intentFactory = { RecordingIntent() })
            assertEquals(Intent.ACTION_MEDIA_BUTTON, svcIntent.action)
            assertNull(svcIntent.getStringExtra(MediaPlaybackService.EXTRA_INTERNAL_COMMAND_TOKEN))
            @Suppress("DEPRECATION")
            assertNotNull(svcIntent.getParcelableExtra<KeyEvent>(Intent.EXTRA_KEY_EVENT))
        }
        assertNull(MediaNotificationBuilder.resolveMediaButtonKeyCode(MediaPlaybackService.ACTION_CLOSE))
        assertNull(MediaNotificationBuilder.resolveMediaButtonKeyCode(MediaPlaybackService.ACTION_CLEAR))

        val broadcastIntent = builder.buildBroadcastActionIntent(MediaPlaybackService.ACTION_CLOSE) { RecordingIntent() }
        assertEquals(MediaPlaybackService.ACTION_CLOSE, broadcastIntent.action)
        assertEquals("top.izuna.foliamajor.android", broadcastIntent.`package`)
    }

    @Test
    fun mediaNotificationActionReceiverCancelsNotificationWithoutStartingServiceWhenProcessRestarted() {
        val previousActive = MediaPlaybackService.activeInstance
        val previousCanceller = MediaNotificationActionReceiver.notificationCancellerOverride
        try {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.activeInstance = null
            val cancelledIds = mutableListOf<Int>()
            MediaNotificationActionReceiver.notificationCancellerOverride = { _, id -> cancelledIds.add(id) }

            val startedServices = mutableListOf<Intent>()
            val ctx = object : ContextWrapper(null) {
                override fun startService(service: Intent?): ComponentName? {
                    if (service != null) startedServices.add(service)
                    return null
                }

                override fun startForegroundService(service: Intent?): ComponentName? {
                    if (service != null) startedServices.add(service)
                    return null
                }
            }

            MediaNotificationActionReceiver.handleAction(ctx, MediaPlaybackService.ACTION_CLOSE)
            assertTrue(MediaPlaybackService.dismissedByUser)
            assertEquals(listOf(MediaPlaybackService.NOTIFICATION_ID), cancelledIds)
            assertTrue(startedServices.isEmpty())

            MediaPlaybackService.resetCloseDismissal()
            MediaNotificationActionReceiver.handleAction(ctx, MediaPlaybackService.ACTION_CLEAR)
            assertEquals(
                listOf(MediaPlaybackService.NOTIFICATION_ID, MediaPlaybackService.NOTIFICATION_ID),
                cancelledIds,
            )
            assertTrue(startedServices.isEmpty())
        } finally {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.activeInstance = previousActive
            MediaNotificationActionReceiver.notificationCancellerOverride = previousCanceller
        }
    }

    @Test
    fun bufferingLayoutUsesPauseActionAndPlayingSmallIcon() {
        val bufferingLayout = MediaNotificationBuilder.buildNotificationLayoutSpec(
            isPlaying = false,
            isBuffering = true,
            isForeground = true,
            nowElapsedMs = 1_000L,
            transitionGraceUntilMs = 0L,
            sdkIntProvider = { Build.VERSION_CODES.O },
            resolveActionLabel = { _, fallback -> fallback },
        )
        assertEquals("pause", bufferingLayout.actions[1].id)
        assertEquals(MediaPlaybackService.ACTION_PAUSE, bufferingLayout.actions[1].intentAction)
        assertEquals(android.R.drawable.ic_media_pause, bufferingLayout.actions[1].iconRes)
        assertTrue(bufferingLayout.ongoing)

        val pausedLayout = MediaNotificationBuilder.buildNotificationLayoutSpec(
            isPlaying = false,
            isBuffering = false,
            isForeground = true,
            nowElapsedMs = 1_000L,
            transitionGraceUntilMs = 0L,
            sdkIntProvider = { Build.VERSION_CODES.O },
            resolveActionLabel = { _, fallback -> fallback },
        )
        assertEquals("play", pausedLayout.actions[1].id)
        assertEquals(MediaPlaybackService.ACTION_PLAY, pausedLayout.actions[1].intentAction)
        assertEquals(android.R.drawable.ic_media_play, pausedLayout.actions[1].iconRes)
        assertFalse(pausedLayout.ongoing)

        assertEquals(
            android.R.drawable.ic_media_play,
            MediaNotificationBuilder.resolveNotificationSmallIcon(isPlaying = true),
        )
        assertEquals(
            android.R.drawable.ic_media_pause,
            MediaNotificationBuilder.resolveNotificationSmallIcon(isPlaying = false),
        )
    }

    @Test
    fun buildVisualKeyDistinguishesBufferingFromPlayingAndDeduplicatesHeartbeats() {
        val bufferingKey = MediaNotificationBuilder.buildVisualKey(
            title = "Song A",
            artist = "Artist A",
            album = "Album A",
            coverUrl = "https://p1.music.126.net/a.jpg",
            artwork = null,
            isPlaying = false,
            isBuffering = true,
            durationMs = 180_000L,
            nowElapsedMs = 1_000L,
            transitionGraceUntilMs = 0L,
        )
        val bufferingHeartbeatKey = MediaNotificationBuilder.buildVisualKey(
            title = "Song A",
            artist = "Artist A",
            album = "Album A",
            coverUrl = "https://p1.music.126.net/a.jpg",
            artwork = null,
            isPlaying = false,
            isBuffering = true,
            durationMs = 180_000L,
            nowElapsedMs = 2_000L,
            transitionGraceUntilMs = 0L,
        )
        val playingKey = MediaNotificationBuilder.buildVisualKey(
            title = "Song A",
            artist = "Artist A",
            album = "Album A",
            coverUrl = "https://p1.music.126.net/a.jpg",
            artwork = null,
            isPlaying = true,
            isBuffering = false,
            durationMs = 180_000L,
            nowElapsedMs = 3_000L,
            transitionGraceUntilMs = 0L,
        )

        assertFalse(bufferingKey.isPlaying)
        assertTrue(bufferingKey.isBuffering)
        assertTrue(playingKey.isPlaying)
        assertFalse(playingKey.isBuffering)
        assertFalse(
            MediaNotificationBuilder.shouldRepostNotification(
                isForeground = true,
                previousKey = bufferingKey,
                nextKey = bufferingHeartbeatKey,
            ),
        )
        assertTrue(
            MediaNotificationBuilder.shouldRepostNotification(
                isForeground = true,
                previousKey = bufferingKey,
                nextKey = playingKey,
            ),
        )
    }
}
