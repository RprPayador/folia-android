package top.izuna.foliamajor.android

import android.support.v4.media.session.PlaybackStateCompat
import android.view.KeyEvent
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import top.izuna.foliamajor.android.media.MediaNotificationVisualKey
import top.izuna.foliamajor.android.media.MediaPlaybackService

class MediaPlaybackServicePolicyTest {

    @Test
    fun delegatesAudioFocusToWebViewAndDoesNotClaimNativeAudioFocus() {
        assertFalse(MediaPlaybackService.MANAGES_NATIVE_AUDIO_FOCUS)

        // Guard via reflection so a competing AudioFocusRequest cannot silently return and
        // cause Android MediaFocusControl to self-evict WebView <audio> playback.
        val fieldNames = MediaPlaybackService::class.java.declaredFields.map { it.name }.toSet()
        assertFalse(fieldNames.contains("audioFocusRequest"))
        assertFalse(fieldNames.contains("audioFocusListener"))
    }

    @Test
    fun artworkHostAllowlistRemainsStrictHttpsKnownStreamingCdnsOnly() {
        assertTrue(MediaPlaybackService.isAllowedArtworkUrl("https://p1.music.126.net/cover.jpg"))
        assertTrue(MediaPlaybackService.isAllowedArtworkUrl("https://f4.bcbits.com/img/a101010_10.jpg"))
        assertTrue(MediaPlaybackService.isAllowedArtworkUrl("https://i1.sndcdn.com/artworks-0001-t500x500.jpg"))
        assertFalse(MediaPlaybackService.isAllowedArtworkUrl("http://p1.music.126.net/cover.jpg"))
        assertFalse(MediaPlaybackService.isAllowedArtworkUrl("http://f4.bcbits.com/img/a101010_10.jpg"))
        assertFalse(MediaPlaybackService.isAllowedArtworkUrl("https://evil.example.com/cover.jpg"))
    }

    @Test
    fun playbackStateAdvertisesCompleteAndroidMediaSessionControlActions() {
        val actions = MediaPlaybackService.SUPPORTED_PLAYBACK_ACTIONS
        assertTrue((actions and PlaybackStateCompat.ACTION_PLAY) != 0L)
        assertTrue((actions and PlaybackStateCompat.ACTION_PAUSE) != 0L)
        assertTrue((actions and PlaybackStateCompat.ACTION_PLAY_PAUSE) != 0L)
        assertTrue((actions and PlaybackStateCompat.ACTION_SKIP_TO_NEXT) != 0L)
        assertTrue((actions and PlaybackStateCompat.ACTION_SKIP_TO_PREVIOUS) != 0L)
        assertTrue((actions and PlaybackStateCompat.ACTION_SEEK_TO) != 0L)
        assertTrue((actions and PlaybackStateCompat.ACTION_STOP) != 0L)
    }

    @Test
    fun resolvesNotificationIntentAndHardwareMediaButtonActionsAccurately() {
        assertEquals("play", MediaPlaybackService.resolveControlActionFromIntentAction(MediaPlaybackService.ACTION_PLAY))
        assertEquals("pause", MediaPlaybackService.resolveControlActionFromIntentAction(MediaPlaybackService.ACTION_PAUSE))
        assertEquals("toggle", MediaPlaybackService.resolveControlActionFromIntentAction(MediaPlaybackService.ACTION_TOGGLE))
        assertEquals("next", MediaPlaybackService.resolveControlActionFromIntentAction(MediaPlaybackService.ACTION_NEXT))
        assertEquals("previous", MediaPlaybackService.resolveControlActionFromIntentAction(MediaPlaybackService.ACTION_PREVIOUS))
        assertNull(MediaPlaybackService.resolveControlActionFromIntentAction(MediaPlaybackService.ACTION_UPDATE))
        assertNull(MediaPlaybackService.resolveControlActionFromIntentAction(MediaPlaybackService.ACTION_CLEAR))
        assertNull(MediaPlaybackService.resolveControlActionFromIntentAction(null))

        assertEquals("play", MediaPlaybackService.resolveMediaButtonAction(KeyEvent.KEYCODE_MEDIA_PLAY, currentlyPlaying = false))
        assertEquals("pause", MediaPlaybackService.resolveMediaButtonAction(KeyEvent.KEYCODE_MEDIA_PAUSE, currentlyPlaying = true))
        assertEquals("pause", MediaPlaybackService.resolveMediaButtonAction(KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE, currentlyPlaying = true))
        assertEquals("play", MediaPlaybackService.resolveMediaButtonAction(KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE, currentlyPlaying = false))
        assertEquals("pause", MediaPlaybackService.resolveMediaButtonAction(KeyEvent.KEYCODE_HEADSETHOOK, currentlyPlaying = true))
        assertEquals("next", MediaPlaybackService.resolveMediaButtonAction(KeyEvent.KEYCODE_MEDIA_NEXT, currentlyPlaying = true))
        assertEquals("previous", MediaPlaybackService.resolveMediaButtonAction(KeyEvent.KEYCODE_MEDIA_PREVIOUS, currentlyPlaying = true))
        assertEquals("stop", MediaPlaybackService.resolveMediaButtonAction(KeyEvent.KEYCODE_MEDIA_STOP, currentlyPlaying = true))
        assertNull(MediaPlaybackService.resolveMediaButtonAction(KeyEvent.KEYCODE_VOLUME_UP, currentlyPlaying = true))
    }

    @Test
    fun clampsSeekPositionsWithinTrackDuration() {
        assertEquals(0L, MediaPlaybackService.clampSeekPosition(-500L, 180_000L))
        assertEquals(42_500L, MediaPlaybackService.clampSeekPosition(42_500L, 180_000L))
        assertEquals(180_000L, MediaPlaybackService.clampSeekPosition(250_000L, 180_000L))
        assertEquals(95_000L, MediaPlaybackService.clampSeekPosition(95_000L, 0L))
    }

    @Test
    fun skipsRedundantNotificationRepostsWhenOnlyPlaybackPositionChanges() {
        val playingKey = MediaNotificationVisualKey(
            title = "Song A",
            artist = "Artist A",
            album = "Album A",
            coverUrl = "https://p1.music.126.net/a.jpg",
            artworkIdentity = 101,
            isPlaying = true,
            hasDuration = true,
        )
        // Already foreground and visually identical -> do not spam NotificationManager.notify().
        assertFalse(MediaPlaybackService.shouldRepostNotification(true, playingKey, playingKey))
        // Not yet foreground -> must post to call startForeground().
        assertTrue(MediaPlaybackService.shouldRepostNotification(false, playingKey, playingKey))
        // Play/pause state changed -> must repost to flip button icon & ongoing flag.
        assertTrue(MediaPlaybackService.shouldRepostNotification(true, playingKey, playingKey.copy(isPlaying = false)))
        // Track title or artwork changed -> must repost.
        assertTrue(MediaPlaybackService.shouldRepostNotification(true, playingKey, playingKey.copy(title = "Song B")))
        assertTrue(MediaPlaybackService.shouldRepostNotification(true, playingKey, playingKey.copy(artworkIdentity = 202)))
        // Explicit force always reposts.
        assertTrue(MediaPlaybackService.shouldRepostNotification(true, playingKey, playingKey, force = true))
    }

    @Test
    fun holdsTransitionLockGracePeriodLongEnoughForBackgroundTrackSwitch() {
        assertTrue(MediaPlaybackService.LOCK_RELEASE_GRACE_MS >= 10_000L)
        assertTrue(MediaPlaybackService.TRANSITION_ONGOING_GRACE_MS >= 5_000L)
        assertTrue(MediaPlaybackService.resolveEffectiveOngoing(isPlaying = true, nowElapsedMs = 10_000L, transitionGraceUntilMs = 0L))
        assertTrue(MediaPlaybackService.resolveEffectiveOngoing(isPlaying = false, nowElapsedMs = 10_000L, transitionGraceUntilMs = 14_000L))
        assertFalse(MediaPlaybackService.resolveEffectiveOngoing(isPlaying = false, nowElapsedMs = 14_000L, transitionGraceUntilMs = 14_000L))
        // Safe no-op when service is not running.
        MediaPlaybackService.activeInstance = null
        MediaPlaybackService.ensureForegroundForBackground()
    }

    @Test
    fun buildsValidDirectWebViewDispatchScriptsForMediaActionsAndBackgroundEvents() {
        val seq1 = FoliaAndroidPlugin.nextMediaActionSeq()
        val seq2 = FoliaAndroidPlugin.nextMediaActionSeq()
        assertTrue(seq2 > seq1)

        val seekScript = FoliaAndroidPlugin.buildMediaActionDispatchScript(seq2, "seekTo", 65_432L)
        assertTrue(seekScript.contains(FoliaAndroidPlugin.MEDIA_ACTION_BROWSER_EVENT))
        val detailStart = seekScript.indexOf("{detail:") + "{detail:".length
        val detailEnd = seekScript.lastIndexOf("}));")
        val parsed = JSONObject(seekScript.substring(detailStart, detailEnd))
        assertEquals(seq2, parsed.getLong("seq"))
        assertEquals("seekTo", parsed.getString("action"))
        assertEquals(65_432L, parsed.getLong("positionMs"))

        val pauseScript = FoliaAndroidPlugin.buildMediaActionDispatchScript(seq1, "pause", null)
        val pauseDetail = JSONObject(
            pauseScript.substring(
                pauseScript.indexOf("{detail:") + "{detail:".length,
                pauseScript.lastIndexOf("}));"),
            ),
        )
        assertEquals("pause", pauseDetail.getString("action"))
        assertFalse(pauseDetail.has("positionMs"))

        val bgScript = FoliaAndroidPlugin.buildBackgroundStateDispatchScript(true)
        assertTrue(bgScript.contains(FoliaAndroidPlugin.BACKGROUND_BROWSER_EVENT))
        val bgDetail = JSONObject(
            bgScript.substring(
                bgScript.indexOf("{detail:") + "{detail:".length,
                bgScript.lastIndexOf("}));"),
            ),
        )
        assertTrue(bgDetail.getBoolean("background"))
    }

    @Test
    fun stalePluginInstanceDestroyDoesNotWipeActiveActionListener() {
        val previousActive = FoliaAndroidPlugin.activeInstance
        val previousListener = MediaPlaybackService.actionListener
        try {
            val olderPlugin = FoliaAndroidPlugin()
            val newerPlugin = FoliaAndroidPlugin()
            val liveListener: (String, Long?) -> Unit = { _, _ -> }

            FoliaAndroidPlugin.activeInstance = newerPlugin
            MediaPlaybackService.actionListener = liveListener

            // Invoking handleOnDestroy on an older plugin instance must not clear newerPlugin's listener.
            val destroyMethod = FoliaAndroidPlugin::class.java.getDeclaredMethod("handleOnDestroy")
            destroyMethod.isAccessible = true
            destroyMethod.invoke(olderPlugin)

            assertEquals(newerPlugin, FoliaAndroidPlugin.activeInstance)
            assertNotNull(MediaPlaybackService.actionListener)
        } finally {
            FoliaAndroidPlugin.activeInstance = previousActive
            MediaPlaybackService.actionListener = previousListener
        }
    }
}
