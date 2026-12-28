package top.izuna.foliamajor.android.media

import android.os.Build
import android.support.v4.media.session.PlaybackStateCompat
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
}
