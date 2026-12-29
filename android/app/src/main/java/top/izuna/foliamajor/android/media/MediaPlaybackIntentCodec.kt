package top.izuna.foliamajor.android.media

import android.content.Context
import android.content.Intent
import android.support.v4.media.session.PlaybackStateCompat
import android.view.KeyEvent
import org.json.JSONArray
import org.json.JSONObject
import java.nio.charset.StandardCharsets

// MediaPlaybackService 无状态 Intent 编解码、队列有界序列化、循环/随机模式映射与进度/关闭策略纯函数工具。

internal object MediaPlaybackIntentCodec {
    private const val MAX_COLD_START_QUEUE_COVER_URL_CHARS = 2048

    fun resolveIntentCoverUrl(coverUrl: String): String =
        if (coverUrl.length <= MediaPlaybackService.MAX_INLINE_ARTWORK_BASE64_CHARS + 64) {
            coverUrl
        } else {
            ""
        }

    fun populateStateUpdateIntent(
        intent: Intent,
        state: MediaPlaybackStateSnapshot,
        queueToken: Long,
        serializedQueueJson: String,
        context: Context? = null,
    ): Intent = intent.apply {
        action = MediaPlaybackService.ACTION_UPDATE
        MediaPlaybackService.attachInternalCommandToken(this, context)
        putExtra(MediaPlaybackService.EXTRA_TITLE, state.title)
        putExtra(MediaPlaybackService.EXTRA_ARTIST, state.artist)
        putExtra(MediaPlaybackService.EXTRA_ALBUM, state.album)
        putExtra(MediaPlaybackService.EXTRA_COVER_URL, resolveIntentCoverUrl(state.coverUrl))
        putExtra(MediaPlaybackService.EXTRA_COVER_PROVIDED, state.coverProvided)
        putExtra(MediaPlaybackService.EXTRA_IS_PLAYING, state.isPlaying)
        putExtra(MediaPlaybackService.EXTRA_IS_BUFFERING, state.isBuffering)
        putExtra(MediaPlaybackService.EXTRA_REQUIRES_NETWORK, state.requiresNetwork)
        putExtra(MediaPlaybackService.EXTRA_MEDIA_ID, state.mediaId)
        putExtra(MediaPlaybackService.EXTRA_DURATION_MS, state.durationMs)
        putExtra(MediaPlaybackService.EXTRA_POSITION_MS, state.positionMs)
        putExtra(MediaPlaybackService.EXTRA_CLOSE_ACK_GENERATION, state.closeAckGeneration)
        putExtra(MediaPlaybackService.EXTRA_QUEUE_PROVIDED, state.queueProvided)
        putExtra(MediaPlaybackService.EXTRA_ACTIVE_MEDIA_STREAM_COUNT, state.activeMediaStreamCount)
        putExtra(MediaPlaybackService.EXTRA_REPEAT_MODE, state.repeatMode)
        putExtra(MediaPlaybackService.EXTRA_SHUFFLE_MODE, state.shuffleMode)
        putExtra(MediaPlaybackService.EXTRA_PENDING_NETWORK_RECOVERY, state.pendingNetworkRecovery)
        if (queueToken > 0L) {
            putExtra(MediaPlaybackService.EXTRA_COLD_START_QUEUE_TOKEN, queueToken)
        }
        if (serializedQueueJson.isNotEmpty()) {
            putExtra(MediaPlaybackService.EXTRA_QUEUE_JSON, serializedQueueJson)
        }
    }

    fun decodeStateUpdateIntent(
        intent: Intent,
        consumeColdStartQueue: (Long) -> PendingColdStartQueueHandoff?,
    ): MediaPlaybackStateSnapshot {
        val queueToken = intent.getLongExtra(MediaPlaybackService.EXTRA_COLD_START_QUEUE_TOKEN, 0L)
        val intentQueueProvided = intent.getBooleanExtra(MediaPlaybackService.EXTRA_QUEUE_PROVIDED, false)
        val handoff = if (queueToken > 0L) consumeColdStartQueue(queueToken) else null
        val serializedQueue = if (handoff == null) {
            deserializeBoundedQueueFromIntent(intent.getStringExtra(MediaPlaybackService.EXTRA_QUEUE_JSON))
        } else {
            emptyList()
        }
        val resolvedQueue = handoff?.queue ?: serializedQueue
        val resolvedQueueProvided = when {
            handoff != null -> handoff.queueProvided
            serializedQueue.isNotEmpty() -> true
            queueToken > 0L -> false
            else -> intentQueueProvided
        }
        return MediaPlaybackStateSnapshot(
            title = intent.getStringExtra(MediaPlaybackService.EXTRA_TITLE)?.ifBlank { "Folia" } ?: "Folia",
            artist = intent.getStringExtra(MediaPlaybackService.EXTRA_ARTIST).orEmpty(),
            album = intent.getStringExtra(MediaPlaybackService.EXTRA_ALBUM).orEmpty(),
            coverUrl = intent.getStringExtra(MediaPlaybackService.EXTRA_COVER_URL).orEmpty(),
            coverProvided = intent.getBooleanExtra(MediaPlaybackService.EXTRA_COVER_PROVIDED, true),
            isPlaying = intent.getBooleanExtra(MediaPlaybackService.EXTRA_IS_PLAYING, false),
            durationMs = intent.getLongExtra(MediaPlaybackService.EXTRA_DURATION_MS, 0L).coerceAtLeast(0L),
            positionMs = intent.getLongExtra(MediaPlaybackService.EXTRA_POSITION_MS, 0L).coerceAtLeast(0L),
            closeAckGeneration = intent.getLongExtra(MediaPlaybackService.EXTRA_CLOSE_ACK_GENERATION, 0L).coerceAtLeast(0L),
            isBuffering = intent.getBooleanExtra(MediaPlaybackService.EXTRA_IS_BUFFERING, false),
            requiresNetwork = intent.getBooleanExtra(MediaPlaybackService.EXTRA_REQUIRES_NETWORK, true),
            mediaId = intent.getStringExtra(MediaPlaybackService.EXTRA_MEDIA_ID).orEmpty(),
            queue = resolvedQueue,
            queueProvided = resolvedQueueProvided,
            activeMediaStreamCount = intent.getIntExtra(
                MediaPlaybackService.EXTRA_ACTIVE_MEDIA_STREAM_COUNT,
                AudioInterruptionPolicy.DEFAULT_APP_MEDIA_STREAM_QUOTA,
            ),
            repeatMode = intent.getStringExtra(MediaPlaybackService.EXTRA_REPEAT_MODE)
                ?: MediaPlaybackService.REPEAT_MODE_OFF,
            shuffleMode = intent.getStringExtra(MediaPlaybackService.EXTRA_SHUFFLE_MODE)
                ?: MediaPlaybackService.SHUFFLE_MODE_NONE,
            pendingNetworkRecovery = intent.getBooleanExtra(MediaPlaybackService.EXTRA_PENDING_NETWORK_RECOVERY, false),
        )
    }

    /** 将播放队列序列化为有界 UTF-8 JSON 字符串，过滤内联 data URL 与超长封面链接。 */
    fun serializeBoundedQueueForIntent(
        queue: List<RecentPlaybackTrack>,
        maxBytes: Int = MediaPlaybackService.MAX_COLD_START_QUEUE_JSON_BYTES,
    ): String {
        if (queue.isEmpty() || maxBytes <= 2) return ""
        val bounded = queue.take(RecentPlaybackStore.MAX_QUEUE_ITEMS)
        val arr = JSONArray()
        var runningBytes = 2 // "[]"
        for (item in bounded) {
            val cleanTitle = item.title.trim()
            if (cleanTitle.isEmpty()) continue
            val rawCover = item.coverUrl.trim()
            val safeCover = when {
                rawCover.isEmpty() -> ""
                rawCover.startsWith("data:", ignoreCase = true) -> ""
                rawCover.length > MAX_COLD_START_QUEUE_COVER_URL_CHARS -> ""
                else -> rawCover
            }
            val obj = JSONObject().apply {
                put("mediaId", item.mediaId.trim())
                put("title", cleanTitle)
                put("artist", item.artist.trim())
                put("album", item.album.trim())
                if (safeCover.isNotEmpty()) put("coverUrl", safeCover)
                if (item.durationMs > 0L) put("durationMs", item.durationMs)
                if (item.positionMs > 0L) put("positionMs", item.positionMs)
                put("requiresNetwork", item.requiresNetwork)
            }
            val itemBytes = obj.toString().toByteArray(StandardCharsets.UTF_8).size + (if (arr.length() > 0) 1 else 0)
            if (runningBytes + itemBytes > maxBytes) {
                break
            }
            arr.put(obj)
            runningBytes += itemBytes
        }
        return if (arr.length() == 0) "" else arr.toString()
    }

    fun deserializeBoundedQueueFromIntent(rawJson: String?): List<RecentPlaybackTrack> {
        val clean = rawJson?.trim().orEmpty()
        if (clean.isEmpty()) return emptyList()
        return try {
            val arr = JSONArray(clean)
            buildList {
                for (i in 0 until minOf(arr.length(), RecentPlaybackStore.MAX_QUEUE_ITEMS)) {
                    val obj = arr.optJSONObject(i) ?: continue
                    val title = obj.optString("title", "").trim()
                    if (title.isEmpty()) continue
                    val artist = obj.optString("artist", "").trim()
                    val album = obj.optString("album", "").trim()
                    val mediaId = obj.optString("mediaId", "").trim().ifEmpty {
                        RecentPlaybackStore.buildFallbackMediaId(title, artist, album)
                    }
                    val rawCover = obj.optString("coverUrl", "").trim()
                    val safeCover = if (
                        rawCover.startsWith("data:", ignoreCase = true) ||
                        rawCover.length > MAX_COLD_START_QUEUE_COVER_URL_CHARS
                    ) {
                        ""
                    } else {
                        rawCover
                    }
                    add(
                        RecentPlaybackTrack(
                            mediaId = mediaId,
                            title = title,
                            artist = artist,
                            album = album,
                            coverUrl = safeCover,
                            durationMs = obj.optLong("durationMs", 0L).coerceAtLeast(0L),
                            positionMs = obj.optLong("positionMs", 0L).coerceAtLeast(0L),
                            requiresNetwork = obj.optBoolean("requiresNetwork", true),
                        ),
                    )
                }
            }
        } catch (_: Exception) {
            emptyList()
        }
    }

    fun shouldSuppressStateUpdate(
        dismissed: Boolean,
        activeCloseGeneration: Long,
        state: MediaPlaybackStateSnapshot,
    ): Boolean {
        if (!dismissed) return false
        if (!state.isPlaying && !state.isBuffering) return true
        return state.closeAckGeneration < activeCloseGeneration
    }

    fun resolveControlActionFromIntentAction(intentAction: String?): String? = when (intentAction) {
        MediaPlaybackService.ACTION_PLAY -> "play"
        MediaPlaybackService.ACTION_PAUSE -> "pause"
        MediaPlaybackService.ACTION_TOGGLE -> "toggle"
        MediaPlaybackService.ACTION_NEXT -> "next"
        MediaPlaybackService.ACTION_PREVIOUS -> "previous"
        MediaPlaybackService.ACTION_CLOSE -> "close"
        else -> null
    }

    fun resolveCustomAction(customAction: String?): String? = when (customAction) {
        MediaPlaybackService.CUSTOM_ACTION_CLOSE -> "close"
        else -> null
    }

    fun mapLoopModeToSessionRepeatMode(loopMode: String?): Int =
        when (loopMode?.trim()?.lowercase()) {
            MediaPlaybackService.REPEAT_MODE_ONE -> PlaybackStateCompat.REPEAT_MODE_ONE
            MediaPlaybackService.REPEAT_MODE_ALL, "group" -> PlaybackStateCompat.REPEAT_MODE_ALL
            else -> PlaybackStateCompat.REPEAT_MODE_NONE
        }

    fun mapSessionRepeatModeToLoopMode(repeatMode: Int): String =
        when (repeatMode) {
            PlaybackStateCompat.REPEAT_MODE_ONE -> MediaPlaybackService.REPEAT_MODE_ONE
            PlaybackStateCompat.REPEAT_MODE_ALL,
            PlaybackStateCompat.REPEAT_MODE_GROUP -> MediaPlaybackService.REPEAT_MODE_ALL
            else -> MediaPlaybackService.REPEAT_MODE_OFF
        }

    fun normalizeSessionRepeatMode(repeatMode: Int): Int =
        mapLoopModeToSessionRepeatMode(mapSessionRepeatModeToLoopMode(repeatMode))

    fun mapShuffleModeToSessionShuffleMode(shuffleMode: String?): Int =
        when (shuffleMode?.trim()?.lowercase()) {
            MediaPlaybackService.SHUFFLE_MODE_ALL, "group", "on", "true" -> PlaybackStateCompat.SHUFFLE_MODE_ALL
            else -> PlaybackStateCompat.SHUFFLE_MODE_NONE
        }

    fun mapShuffleEnabledToSessionShuffleMode(enabled: Boolean): Int =
        if (enabled) PlaybackStateCompat.SHUFFLE_MODE_ALL else PlaybackStateCompat.SHUFFLE_MODE_NONE

    fun mapSessionShuffleModeToWire(shuffleMode: Int): String =
        when (shuffleMode) {
            PlaybackStateCompat.SHUFFLE_MODE_ALL,
            PlaybackStateCompat.SHUFFLE_MODE_GROUP -> MediaPlaybackService.SHUFFLE_MODE_ALL
            else -> MediaPlaybackService.SHUFFLE_MODE_NONE
        }

    fun normalizeSessionShuffleMode(shuffleMode: Int): Int =
        mapShuffleModeToSessionShuffleMode(mapSessionShuffleModeToWire(shuffleMode))

    fun resolveMediaButtonAction(keyCode: Int, currentlyPlaying: Boolean): String? = when (keyCode) {
        KeyEvent.KEYCODE_MEDIA_PLAY -> "play"
        KeyEvent.KEYCODE_MEDIA_PAUSE -> "pause"
        KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE,
        KeyEvent.KEYCODE_HEADSETHOOK -> if (currentlyPlaying) "pause" else "play"
        KeyEvent.KEYCODE_MEDIA_NEXT -> "next"
        KeyEvent.KEYCODE_MEDIA_PREVIOUS -> "previous"
        KeyEvent.KEYCODE_MEDIA_FAST_FORWARD -> "fastForward"
        KeyEvent.KEYCODE_MEDIA_REWIND -> "rewind"
        KeyEvent.KEYCODE_MEDIA_STOP -> "stop"
        else -> null
    }

    fun clampSeekPosition(positionMs: Long, durationMs: Long): Long {
        val nonNegative = positionMs.coerceAtLeast(0L)
        return if (durationMs > 0L) nonNegative.coerceAtMost(durationMs) else nonNegative
    }

    fun estimateCurrentPositionMs(
        basePositionMs: Long,
        durationMs: Long,
        isPlaying: Boolean,
        lastUpdateElapsedMs: Long,
        nowElapsedMs: Long,
    ): Long {
        if (!isPlaying || lastUpdateElapsedMs <= 0L || nowElapsedMs <= lastUpdateElapsedMs) {
            return clampSeekPosition(basePositionMs, durationMs)
        }
        val elapsed = nowElapsedMs - lastUpdateElapsedMs
        return clampSeekPosition(basePositionMs + elapsed, durationMs)
    }
}
