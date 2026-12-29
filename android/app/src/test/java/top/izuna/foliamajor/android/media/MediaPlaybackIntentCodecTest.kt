package top.izuna.foliamajor.android.media

import android.content.Intent
import android.support.v4.media.session.PlaybackStateCompat
import android.view.KeyEvent
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.nio.charset.StandardCharsets
import java.util.concurrent.atomic.AtomicInteger

// MediaPlaybackIntentCodec 纯 JVM 单元测试：覆盖状态 Intent 往返编解码、队列有界序列化、模式映射、媒体按键解析、位置估算与关闭抑制判定。

class MediaPlaybackIntentCodecTest {

    private class RecordingIntent : Intent() {
        private var recordedAction: String? = null
        private val stringExtras = LinkedHashMap<String, String?>()
        private val boolExtras = LinkedHashMap<String, Boolean>()
        private val longExtras = LinkedHashMap<String, Long>()
        private val intExtras = LinkedHashMap<String, Int>()

        override fun setAction(action: String?): Intent {
            recordedAction = action
            return this
        }

        override fun getAction(): String? = recordedAction

        override fun putExtra(name: String, value: String?): Intent {
            stringExtras[name] = value
            return this
        }

        override fun getStringExtra(name: String): String? = stringExtras[name]

        override fun putExtra(name: String, value: Boolean): Intent {
            boolExtras[name] = value
            return this
        }

        override fun getBooleanExtra(name: String, defaultValue: Boolean): Boolean = boolExtras[name] ?: defaultValue

        override fun putExtra(name: String, value: Long): Intent {
            longExtras[name] = value
            return this
        }

        override fun getLongExtra(name: String, defaultValue: Long): Long = longExtras[name] ?: defaultValue

        override fun putExtra(name: String, value: Int): Intent {
            intExtras[name] = value
            return this
        }

        override fun getIntExtra(name: String, defaultValue: Int): Int = intExtras[name] ?: defaultValue

        fun containsStringExtra(name: String): Boolean = stringExtras.containsKey(name)
        fun containsLongExtra(name: String): Boolean = longExtras.containsKey(name)
    }

    @Test
    fun populateAndDecodeStateUpdateIntentRoundTripsAllFieldsAndAction() {
        val original = MediaPlaybackStateSnapshot(
            title = "Midnight City",
            artist = "M83",
            album = "Hurry Up, We're Dreaming",
            coverUrl = "https://cdn.example.com/cover.jpg",
            isPlaying = true,
            durationMs = 243_000L,
            positionMs = 67_500L,
            closeAckGeneration = 9L,
            isBuffering = true,
            requiresNetwork = false,
            mediaId = "track-42",
            queue = emptyList(),
            queueProvided = true,
            activeMediaStreamCount = AudioInterruptionPolicy.DUAL_DECK_APP_MEDIA_STREAM_QUOTA,
            coverProvided = false,
            repeatMode = MediaPlaybackService.REPEAT_MODE_ONE,
            shuffleMode = MediaPlaybackService.SHUFFLE_MODE_ALL,
            pendingNetworkRecovery = true,
        )
        val intent = RecordingIntent()
        val returned = MediaPlaybackIntentCodec.populateStateUpdateIntent(
            intent = intent,
            state = original,
            queueToken = 0L,
            serializedQueueJson = "",
        )
        assertTrue(returned === intent)
        assertEquals(MediaPlaybackService.ACTION_UPDATE, intent.action)
        assertFalse(intent.containsLongExtra(MediaPlaybackService.EXTRA_COLD_START_QUEUE_TOKEN))
        assertFalse(intent.containsStringExtra(MediaPlaybackService.EXTRA_QUEUE_JSON))

        val consumeCalls = AtomicInteger(0)
        val decoded = MediaPlaybackIntentCodec.decodeStateUpdateIntent(intent) {
            consumeCalls.incrementAndGet()
            null
        }
        assertEquals(0, consumeCalls.get())
        assertEquals(original, decoded)
    }

    @Test
    fun decodeStateUpdateIntentPrioritizesColdStartHandoffOverJsonAndIntentFlag() {
        val handoffTrack = RecentPlaybackTrack(
            mediaId = "handoff-1",
            title = "Handoff Track",
            artist = "Handoff Artist",
            album = "Handoff Album",
            coverUrl = "https://example.com/h.jpg",
            durationMs = 150_000L,
            positionMs = 5_000L,
            requiresNetwork = false,
        )
        val jsonTrack = RecentPlaybackTrack(
            mediaId = "json-1",
            title = "JSON Track",
            artist = "JSON Artist",
            album = "JSON Album",
            coverUrl = "https://example.com/j.jpg",
            durationMs = 200_000L,
        )
        val serializedJson = MediaPlaybackIntentCodec.serializeBoundedQueueForIntent(listOf(jsonTrack))
        val baseState = MediaPlaybackStateSnapshot(
            title = "Now Playing",
            artist = "Artist",
            album = "Album",
            coverUrl = "",
            isPlaying = true,
            durationMs = 100_000L,
            positionMs = 1_000L,
            queueProvided = true,
        )

        // 分支 1a：命中交接对象且 handoff.queueProvided = true，跳过 JSON 反序列化
        val intentWithTrueHandoff = MediaPlaybackIntentCodec.populateStateUpdateIntent(
            intent = RecordingIntent(),
            state = baseState.copy(queueProvided = false),
            queueToken = 101L,
            serializedQueueJson = serializedJson,
        )
        val decodedTrueHandoff = MediaPlaybackIntentCodec.decodeStateUpdateIntent(intentWithTrueHandoff) { token ->
            assertEquals(101L, token)
            PendingColdStartQueueHandoff(
                token = token,
                queue = listOf(handoffTrack),
                queueProvided = true,
            )
        }
        assertTrue(decodedTrueHandoff.queueProvided)
        assertEquals(listOf(handoffTrack), decodedTrueHandoff.queue)

        // 分支 1b：命中交接对象且 handoff.queueProvided = false，即使 EXTRA_QUEUE_JSON 非空与 EXTRA_QUEUE_PROVIDED = true 仍以交接为准
        val intentWithFalseHandoff = MediaPlaybackIntentCodec.populateStateUpdateIntent(
            intent = RecordingIntent(),
            state = baseState.copy(queueProvided = true),
            queueToken = 102L,
            serializedQueueJson = serializedJson,
        )
        val decodedFalseHandoff = MediaPlaybackIntentCodec.decodeStateUpdateIntent(intentWithFalseHandoff) { token ->
            assertEquals(102L, token)
            PendingColdStartQueueHandoff(
                token = token,
                queue = emptyList(),
                queueProvided = false,
            )
        }
        assertFalse(decodedFalseHandoff.queueProvided)
        assertTrue(decodedFalseHandoff.queue.isEmpty())
    }

    @Test
    fun decodeStateUpdateIntentHandlesJsonFallbackStaleTokenAndPassThroughQueueProvided() {
        val jsonTrack = RecentPlaybackTrack(
            mediaId = "json-track",
            title = "Fallback Track",
            artist = "Artist",
            album = "Album",
            coverUrl = "https://example.com/fallback.jpg",
            durationMs = 180_000L,
        )
        val serializedJson = MediaPlaybackIntentCodec.serializeBoundedQueueForIntent(listOf(jsonTrack))
        val baseState = MediaPlaybackStateSnapshot(
            title = "Track",
            artist = "Artist",
            album = "Album",
            coverUrl = "",
            isPlaying = false,
            durationMs = 100_000L,
            positionMs = 0L,
        )

        // 分支 2：未命中交接但 EXTRA_QUEUE_JSON 非空，resolvedQueueProvided 强制为 true（即使 EXTRA_QUEUE_PROVIDED = false）
        val intentWithJsonOnly = MediaPlaybackIntentCodec.populateStateUpdateIntent(
            intent = RecordingIntent(),
            state = baseState.copy(queueProvided = false),
            queueToken = 201L,
            serializedQueueJson = serializedJson,
        )
        val decodedJsonFallback = MediaPlaybackIntentCodec.decodeStateUpdateIntent(intentWithJsonOnly) { null }
        assertTrue(decodedJsonFallback.queueProvided)
        assertEquals(1, decodedJsonFallback.queue.size)
        assertEquals("json-track", decodedJsonFallback.queue[0].mediaId)

        // 分支 3：queueToken > 0L 但交接返回 null 且无有效 JSON，强制回落为 false（即使 EXTRA_QUEUE_PROVIDED = true）
        val intentWithStaleToken = MediaPlaybackIntentCodec.populateStateUpdateIntent(
            intent = RecordingIntent(),
            state = baseState.copy(queueProvided = true),
            queueToken = 202L,
            serializedQueueJson = "",
        )
        val decodedStaleToken = MediaPlaybackIntentCodec.decodeStateUpdateIntent(intentWithStaleToken) { null }
        assertFalse(decodedStaleToken.queueProvided)
        assertTrue(decodedStaleToken.queue.isEmpty())

        // queueToken > 0L + 损坏 JSON 同样无有效队列，回落为 false
        val intentWithBrokenJson = MediaPlaybackIntentCodec.populateStateUpdateIntent(
            intent = RecordingIntent(),
            state = baseState.copy(queueProvided = true),
            queueToken = 203L,
            serializedQueueJson = "{broken-json",
        )
        val decodedBrokenJson = MediaPlaybackIntentCodec.decodeStateUpdateIntent(intentWithBrokenJson) { null }
        assertFalse(decodedBrokenJson.queueProvided)
        assertTrue(decodedBrokenJson.queue.isEmpty())

        // 分支 4：无令牌且无 JSON 时按 EXTRA_QUEUE_PROVIDED 原样透传（true 与 false）
        val intentPassThroughTrue = MediaPlaybackIntentCodec.populateStateUpdateIntent(
            intent = RecordingIntent(),
            state = baseState.copy(queueProvided = true),
            queueToken = 0L,
            serializedQueueJson = "",
        )
        assertTrue(MediaPlaybackIntentCodec.decodeStateUpdateIntent(intentPassThroughTrue) { null }.queueProvided)

        val passThroughFalseIntent = RecordingIntent()
        MediaPlaybackIntentCodec.populateStateUpdateIntent(
            intent = passThroughFalseIntent,
            state = baseState.copy(queueProvided = false),
            queueToken = -5L,
            serializedQueueJson = "",
        )
        assertFalse(passThroughFalseIntent.containsLongExtra(MediaPlaybackService.EXTRA_COLD_START_QUEUE_TOKEN))
        assertFalse(MediaPlaybackIntentCodec.decodeStateUpdateIntent(passThroughFalseIntent) { null }.queueProvided)
    }

    @Test
    fun populateAndDecodeSanitizeBoundariesAndFallbackDefaults() {
        val exactLimitCover = "data:image/jpeg;base64," +
            "A".repeat(MediaPlaybackService.MAX_INLINE_ARTWORK_BASE64_CHARS + 64 - "data:image/jpeg;base64,".length)
        val oversizedCover = exactLimitCover + "B"

        val boundaryIntent = MediaPlaybackIntentCodec.populateStateUpdateIntent(
            intent = RecordingIntent(),
            state = MediaPlaybackStateSnapshot(
                title = "   ",
                artist = "A",
                album = "B",
                coverUrl = oversizedCover,
                isPlaying = false,
                durationMs = -100L,
                positionMs = -50L,
                closeAckGeneration = -3L,
            ),
            queueToken = 0L,
            serializedQueueJson = "",
        )
        assertEquals("", boundaryIntent.getStringExtra(MediaPlaybackService.EXTRA_COVER_URL))

        val decodedSanitized = MediaPlaybackIntentCodec.decodeStateUpdateIntent(boundaryIntent) { null }
        assertEquals("Folia", decodedSanitized.title)
        assertEquals("", decodedSanitized.coverUrl)
        assertEquals(0L, decodedSanitized.durationMs)
        assertEquals(0L, decodedSanitized.positionMs)
        assertEquals(0L, decodedSanitized.closeAckGeneration)

        // 恰好达到阈值上限的封面应完整保留
        val exactLimitIntent = MediaPlaybackIntentCodec.populateStateUpdateIntent(
            intent = RecordingIntent(),
            state = MediaPlaybackStateSnapshot(
                title = "Valid Title",
                artist = "",
                album = "",
                coverUrl = exactLimitCover,
                isPlaying = false,
                durationMs = 0L,
                positionMs = 0L,
            ),
            queueToken = 0L,
            serializedQueueJson = "",
        )
        assertEquals(exactLimitCover, exactLimitIntent.getStringExtra(MediaPlaybackService.EXTRA_COVER_URL))

        // 完全空的 Intent 应回退到所有契约默认值
        val emptyIntent = RecordingIntent()
        val decodedDefaults = MediaPlaybackIntentCodec.decodeStateUpdateIntent(emptyIntent) { null }
        assertEquals("Folia", decodedDefaults.title)
        assertEquals("", decodedDefaults.artist)
        assertEquals("", decodedDefaults.album)
        assertEquals("", decodedDefaults.coverUrl)
        assertTrue(decodedDefaults.coverProvided)
        assertFalse(decodedDefaults.isPlaying)
        assertFalse(decodedDefaults.isBuffering)
        assertTrue(decodedDefaults.requiresNetwork)
        assertEquals("", decodedDefaults.mediaId)
        assertEquals(0L, decodedDefaults.durationMs)
        assertEquals(0L, decodedDefaults.positionMs)
        assertEquals(0L, decodedDefaults.closeAckGeneration)
        assertEquals(AudioInterruptionPolicy.DEFAULT_APP_MEDIA_STREAM_QUOTA, decodedDefaults.activeMediaStreamCount)
        assertEquals(MediaPlaybackService.REPEAT_MODE_OFF, decodedDefaults.repeatMode)
        assertEquals(MediaPlaybackService.SHUFFLE_MODE_NONE, decodedDefaults.shuffleMode)
        assertFalse(decodedDefaults.pendingNetworkRecovery)
        assertFalse(decodedDefaults.queueProvided)
        assertTrue(decodedDefaults.queue.isEmpty())
    }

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
