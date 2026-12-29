package top.izuna.foliamajor.android.media

import android.support.v4.media.session.PlaybackStateCompat
import android.view.KeyEvent
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.nio.charset.StandardCharsets

// MediaPlaybackIntentCodec 纯 JVM 单元测试：覆盖队列有界序列化、模式映射、媒体按键解析、位置估算与关闭抑制判定。

class MediaPlaybackIntentCodecTest {

    @Test
    fun serializeAndDeserializeBoundedQueueFiltersInlineCoversAndEnforcesByteCap() {
        val tracks = listOf(
            RecentPlaybackTrack(
                mediaId = "id-1",
                title = " Track One ",
                artist = " Artist A ",
                album = " Album A ",
                coverUrl = "data:image/png;base64,AAAA",
                durationMs = 180_000L,
                positionMs = 12_000L,
                requiresNetwork = true,
            ),
            RecentPlaybackTrack(
                mediaId = "",
                title = "Track Two",
                artist = "Artist B",
                album = "Album B",
                coverUrl = "https://example.com/cover2.jpg",
                durationMs = 200_000L,
                positionMs = 0L,
                requiresNetwork = false,
            ),
            RecentPlaybackTrack(
                mediaId = "id-blank",
                title = "   ",
                artist = "Ignored",
                album = "Ignored",
                coverUrl = "",
                durationMs = 1000L,
            ),
        )

        val json = MediaPlaybackIntentCodec.serializeBoundedQueueForIntent(tracks)
        assertTrue(json.isNotEmpty())
        val parsed = MediaPlaybackIntentCodec.deserializeBoundedQueueFromIntent(json)
        assertEquals(2, parsed.size)
        assertEquals("id-1", parsed[0].mediaId)
        assertEquals("Track One", parsed[0].title)
        assertEquals("", parsed[0].coverUrl)
        assertEquals(180_000L, parsed[0].durationMs)
        assertEquals(12_000L, parsed[0].positionMs)
        assertEquals("https://example.com/cover2.jpg", parsed[1].coverUrl)
        assertFalse(parsed[1].requiresNetwork)
        assertTrue(parsed[1].mediaId.isNotBlank())

        // 极小字节上限应截断而非超限
        val cappedJson = MediaPlaybackIntentCodec.serializeBoundedQueueForIntent(tracks, maxBytes = 150)
        assertTrue(cappedJson.toByteArray(StandardCharsets.UTF_8).size <= 150)
        assertEquals(1, MediaPlaybackIntentCodec.deserializeBoundedQueueFromIntent(cappedJson).size)

        // 非法或空 JSON 安全返回空列表
        assertTrue(MediaPlaybackIntentCodec.deserializeBoundedQueueFromIntent("not-json").isEmpty())
        assertTrue(MediaPlaybackIntentCodec.deserializeBoundedQueueFromIntent("").isEmpty())
        assertTrue(MediaPlaybackIntentCodec.deserializeBoundedQueueFromIntent(null).isEmpty())
    }

    @Test
    fun resolvesControlCustomAndMediaButtonActions() {
        assertEquals("play", MediaPlaybackIntentCodec.resolveControlActionFromIntentAction(MediaPlaybackService.ACTION_PLAY))
        assertEquals("pause", MediaPlaybackIntentCodec.resolveControlActionFromIntentAction(MediaPlaybackService.ACTION_PAUSE))
        assertEquals("toggle", MediaPlaybackIntentCodec.resolveControlActionFromIntentAction(MediaPlaybackService.ACTION_TOGGLE))
        assertEquals("next", MediaPlaybackIntentCodec.resolveControlActionFromIntentAction(MediaPlaybackService.ACTION_NEXT))
        assertEquals("previous", MediaPlaybackIntentCodec.resolveControlActionFromIntentAction(MediaPlaybackService.ACTION_PREVIOUS))
        assertEquals("close", MediaPlaybackIntentCodec.resolveControlActionFromIntentAction(MediaPlaybackService.ACTION_CLOSE))
        assertNull(MediaPlaybackIntentCodec.resolveControlActionFromIntentAction("unknown"))

        assertEquals("close", MediaPlaybackIntentCodec.resolveCustomAction(MediaPlaybackService.CUSTOM_ACTION_CLOSE))
        assertNull(MediaPlaybackIntentCodec.resolveCustomAction("other"))

        assertEquals("pause", MediaPlaybackIntentCodec.resolveMediaButtonAction(KeyEvent.KEYCODE_HEADSETHOOK, currentlyPlaying = true))
        assertEquals("play", MediaPlaybackIntentCodec.resolveMediaButtonAction(KeyEvent.KEYCODE_HEADSETHOOK, currentlyPlaying = false))
        assertEquals("fastForward", MediaPlaybackIntentCodec.resolveMediaButtonAction(KeyEvent.KEYCODE_MEDIA_FAST_FORWARD, currentlyPlaying = true))
        assertEquals("rewind", MediaPlaybackIntentCodec.resolveMediaButtonAction(KeyEvent.KEYCODE_MEDIA_REWIND, currentlyPlaying = false))
        assertNull(MediaPlaybackIntentCodec.resolveMediaButtonAction(KeyEvent.KEYCODE_UNKNOWN, currentlyPlaying = false))
    }

    @Test
    fun mapsRepeatAndShuffleModesBidirectionally() {
        assertEquals(PlaybackStateCompat.REPEAT_MODE_ONE, MediaPlaybackIntentCodec.mapLoopModeToSessionRepeatMode("one"))
        assertEquals(PlaybackStateCompat.REPEAT_MODE_ALL, MediaPlaybackIntentCodec.mapLoopModeToSessionRepeatMode("ALL"))
        assertEquals(PlaybackStateCompat.REPEAT_MODE_ALL, MediaPlaybackIntentCodec.mapLoopModeToSessionRepeatMode("group"))
        assertEquals(PlaybackStateCompat.REPEAT_MODE_NONE, MediaPlaybackIntentCodec.mapLoopModeToSessionRepeatMode("off"))

        assertEquals(MediaPlaybackService.REPEAT_MODE_ONE, MediaPlaybackIntentCodec.mapSessionRepeatModeToLoopMode(PlaybackStateCompat.REPEAT_MODE_ONE))
        assertEquals(MediaPlaybackService.REPEAT_MODE_ALL, MediaPlaybackIntentCodec.mapSessionRepeatModeToLoopMode(PlaybackStateCompat.REPEAT_MODE_GROUP))
        assertEquals(MediaPlaybackService.REPEAT_MODE_OFF, MediaPlaybackIntentCodec.mapSessionRepeatModeToLoopMode(PlaybackStateCompat.REPEAT_MODE_NONE))
        assertEquals(PlaybackStateCompat.REPEAT_MODE_ALL, MediaPlaybackIntentCodec.normalizeSessionRepeatMode(PlaybackStateCompat.REPEAT_MODE_GROUP))

        assertEquals(PlaybackStateCompat.SHUFFLE_MODE_ALL, MediaPlaybackIntentCodec.mapShuffleModeToSessionShuffleMode("on"))
        assertEquals(PlaybackStateCompat.SHUFFLE_MODE_ALL, MediaPlaybackIntentCodec.mapShuffleModeToSessionShuffleMode("true"))
        assertEquals(PlaybackStateCompat.SHUFFLE_MODE_NONE, MediaPlaybackIntentCodec.mapShuffleModeToSessionShuffleMode("none"))
        assertEquals(PlaybackStateCompat.SHUFFLE_MODE_ALL, MediaPlaybackIntentCodec.mapShuffleEnabledToSessionShuffleMode(true))
        assertEquals(PlaybackStateCompat.SHUFFLE_MODE_NONE, MediaPlaybackIntentCodec.mapShuffleEnabledToSessionShuffleMode(false))
        assertEquals(MediaPlaybackService.SHUFFLE_MODE_ALL, MediaPlaybackIntentCodec.mapSessionShuffleModeToWire(PlaybackStateCompat.SHUFFLE_MODE_GROUP))
        assertEquals(PlaybackStateCompat.SHUFFLE_MODE_ALL, MediaPlaybackIntentCodec.normalizeSessionShuffleMode(PlaybackStateCompat.SHUFFLE_MODE_GROUP))
    }

    @Test
    fun clampsAndEstimatesPositionAndEvaluatesCloseSuppression() {
        assertEquals(0L, MediaPlaybackIntentCodec.clampSeekPosition(-500L, 100_000L))
        assertEquals(100_000L, MediaPlaybackIntentCodec.clampSeekPosition(120_000L, 100_000L))
        assertEquals(50_000L, MediaPlaybackIntentCodec.clampSeekPosition(50_000L, 0L))

        assertEquals(
            25_000L,
            MediaPlaybackIntentCodec.estimateCurrentPositionMs(
                basePositionMs = 20_000L,
                durationMs = 100_000L,
                isPlaying = true,
                lastUpdateElapsedMs = 10_000L,
                nowElapsedMs = 15_000L,
            ),
        )
        assertEquals(
            20_000L,
            MediaPlaybackIntentCodec.estimateCurrentPositionMs(
                basePositionMs = 20_000L,
                durationMs = 100_000L,
                isPlaying = false,
                lastUpdateElapsedMs = 10_000L,
                nowElapsedMs = 15_000L,
            ),
        )

        val pausedState = MediaPlaybackStateSnapshot(
            title = "S",
            artist = "A",
            album = "B",
            coverUrl = "",
            isPlaying = false,
            durationMs = 100_000L,
            positionMs = 0L,
            closeAckGeneration = 5L,
        )
        assertFalse(MediaPlaybackIntentCodec.shouldSuppressStateUpdate(dismissed = false, activeCloseGeneration = 5L, state = pausedState))
        assertTrue(MediaPlaybackIntentCodec.shouldSuppressStateUpdate(dismissed = true, activeCloseGeneration = 5L, state = pausedState))
        assertTrue(
            MediaPlaybackIntentCodec.shouldSuppressStateUpdate(
                dismissed = true,
                activeCloseGeneration = 5L,
                state = pausedState.copy(isPlaying = true, closeAckGeneration = 4L),
            ),
        )
        assertFalse(
            MediaPlaybackIntentCodec.shouldSuppressStateUpdate(
                dismissed = true,
                activeCloseGeneration = 5L,
                state = pausedState.copy(isPlaying = true, closeAckGeneration = 5L),
            ),
        )
    }

    @Test
    fun resolveIntentCoverUrlDropsOversizedInlinePayload() {
        val normalUrl = "https://example.com/art.jpg"
        assertEquals(normalUrl, MediaPlaybackIntentCodec.resolveIntentCoverUrl(normalUrl))
        val oversized = "data:image/jpeg;base64," + "A".repeat(MediaPlaybackService.MAX_INLINE_ARTWORK_BASE64_CHARS + 100)
        assertEquals("", MediaPlaybackIntentCodec.resolveIntentCoverUrl(oversized))
    }
}
