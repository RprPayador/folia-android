package top.izuna.foliamajor.android.media

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import top.izuna.foliamajor.android.FoliaNativeLogger
import top.izuna.foliamajor.android.local.AndroidLocalCoverStore

data class RecentPlaybackTrack(
    val mediaId: String,
    val title: String,
    val artist: String,
    val album: String,
    val coverUrl: String = "",
    val durationMs: Long = 0L,
    val positionMs: Long = 0L,
    val requiresNetwork: Boolean = true,
)

data class RecentPlaybackSnapshot(
    val recentTrack: RecentPlaybackTrack,
    val queue: List<RecentPlaybackTrack> = emptyList(),
    val updatedAtMs: Long = 0L,
)

internal interface RecentPlaybackStorage {
    fun read(): String?
    fun write(rawJson: String)
    fun clear()
}

internal class SharedPrefsRecentPlaybackStorage(context: Context) : RecentPlaybackStorage {
    private val prefs = context.applicationContext.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

    override fun read(): String? = prefs.getString(KEY_SNAPSHOT, null)

    override fun write(rawJson: String) {
        prefs.edit().putString(KEY_SNAPSHOT, rawJson).apply()
    }

    override fun clear() {
        prefs.edit().remove(KEY_SNAPSHOT).apply()
    }

    companion object {
        private const val PREFS_NAME = "folia_recent_playback"
        private const val KEY_SNAPSHOT = "recent_playback_snapshot_v1"
    }
}

/**
 * Persists the most recently played track and compact recent history/queue for Android 11+
 * `EXTRA_RECENT` media resumption and Android Auto `MediaBrowserServiceCompat` browsing.
 */
internal class RecentPlaybackStore(
    private val storage: RecentPlaybackStorage,
    private val inlineCoverPersister: ((String) -> String?)? = null,
    private val positionPersistThrottleMs: Long = DEFAULT_POSITION_PERSIST_THROTTLE_MS,
    private val logger: FoliaNativeLogger = FoliaNativeLogger.NOOP,
) {
    companion object {
        const val MAX_QUEUE_ITEMS = 20
        const val DEFAULT_POSITION_PERSIST_THROTTLE_MS = 30_000L
        private const val MAX_PERSISTED_COVER_URL_CHARS = 2048

        internal fun sanitizeCoverUrl(
            url: String,
            inlineCoverPersister: ((String) -> String?)? = null,
        ): String {
            val trimmed = url.trim()
            return when {
                trimmed.isEmpty() -> ""
                trimmed.startsWith(AndroidLocalCoverStore.LOCAL_COVER_PATH_PREFIX) ->
                    AndroidLocalCoverStore.normalizeLocalCoverPath(trimmed).orEmpty()
                MediaArtworkCache.isValidCacheKey(trimmed) -> trimmed
                trimmed.startsWith("data:", ignoreCase = true) -> {
                    if (!MediaPlaybackService.isInlineArtworkDataUrl(trimmed)) {
                        ""
                    } else {
                        val persistedKey = inlineCoverPersister?.invoke(trimmed)
                            ?: MediaArtworkCache.buildInlineCacheKeyFromDataUrl(trimmed)
                        if (MediaArtworkCache.isValidCacheKey(persistedKey)) persistedKey!! else ""
                    }
                }
                trimmed.length > MAX_PERSISTED_COVER_URL_CHARS -> ""
                else -> trimmed
            }
        }

        internal fun buildFallbackMediaId(title: String, artist: String, album: String): String =
            "track:${title.trim()}|${artist.trim()}|${album.trim()}"
    }

    private val lock = Any()

    @Volatile
    private var cached: RecentPlaybackSnapshot? = null
    @Volatile
    private var loaded: Boolean = false
    private var lastStructuralFingerprint: String? = null
    private var lastPersistedWallMs: Long = 0L

    fun load(): RecentPlaybackSnapshot? {
        if (loaded) return cached
        synchronized(lock) {
            if (!loaded) {
                cached = parseSnapshot(storage.read())
                loaded = true
            }
            return cached
        }
    }

    private fun buildQueueStructuralFingerprint(queue: List<RecentPlaybackTrack>): String =
        queue.take(MAX_QUEUE_ITEMS).joinToString("\n") { item ->
            val itemTitle = item.title.trim()
            val itemMediaId = item.mediaId.trim().ifEmpty {
                buildFallbackMediaId(itemTitle, item.artist, item.album)
            }
            "$itemMediaId|$itemTitle|${item.artist.trim()}|${item.album.trim()}|${item.coverUrl.trim()}|${item.durationMs.coerceAtLeast(0L)}|${item.requiresNetwork}"
        }

    private fun isPositionOnlyUpdateLocked(
        previous: RecentPlaybackSnapshot,
        mediaId: String,
        cleanTitle: String,
        state: MediaPlaybackStateSnapshot,
        incomingFingerprint: String,
    ): Boolean {
        val prevTrack = previous.recentTrack
        if (prevTrack.mediaId != mediaId ||
            prevTrack.title != cleanTitle ||
            prevTrack.artist != state.artist.trim() ||
            prevTrack.album != state.album.trim() ||
            prevTrack.durationMs != state.durationMs.coerceAtLeast(0L) ||
            prevTrack.requiresNetwork != state.requiresNetwork
        ) {
            return false
        }
        if (lastStructuralFingerprint != null && incomingFingerprint == lastStructuralFingerprint) {
            return true
        }
        val incomingCover = state.coverUrl.trim()
        val coverUnchanged = !state.coverProvided ||
            incomingCover.isEmpty() ||
            incomingCover == prevTrack.coverUrl
        if (!coverUnchanged) return false
        if (!state.queueProvided && state.queue.isEmpty()) {
            return true
        }
        if (state.queue.isEmpty() && previous.queue.isEmpty()) {
            return true
        }
        val boundedIncoming = state.queue.take(MAX_QUEUE_ITEMS)
        if (boundedIncoming.size != previous.queue.size) return false
        for (i in boundedIncoming.indices) {
            val inc = boundedIncoming[i]
            val prevItem = previous.queue[i]
            val incTitle = inc.title.trim()
            val incMediaId = inc.mediaId.trim().ifEmpty {
                buildFallbackMediaId(incTitle, inc.artist, inc.album)
            }
            if (incMediaId != prevItem.mediaId ||
                incTitle != prevItem.title ||
                inc.artist.trim() != prevItem.artist ||
                inc.album.trim() != prevItem.album ||
                inc.durationMs.coerceAtLeast(0L) != prevItem.durationMs ||
                inc.requiresNetwork != prevItem.requiresNetwork
            ) {
                return false
            }
            val incCover = inc.coverUrl.trim()
            if (incCover.isNotEmpty() && incCover != prevItem.coverUrl) {
                return false
            }
        }
        return true
    }

    private fun shouldPersistPositionLocked(nowWallMs: Long): Boolean {
        if (positionPersistThrottleMs <= 0L) return true
        if (lastPersistedWallMs <= 0L) return true
        if (nowWallMs < lastPersistedWallMs) return true
        return (nowWallMs - lastPersistedWallMs) >= positionPersistThrottleMs
    }

    /**
     * 仅推进当前曲目播放位置（与可选时长修正），跳过内联封面落盘并对全量 JSON 序列化写入实施节流。
     */
    fun recordPositionUpdate(
        mediaId: String,
        positionMs: Long,
        durationMs: Long = -1L,
        nowWallMs: Long = System.currentTimeMillis(),
    ): RecentPlaybackSnapshot? = synchronized(lock) {
        val previous = load() ?: return null
        val cleanMediaId = mediaId.trim()
        if (cleanMediaId.isNotEmpty() && previous.recentTrack.mediaId != cleanMediaId) {
            return previous
        }
        val safePos = positionMs.coerceAtLeast(0L)
        val safeDur = if (durationMs >= 0L) durationMs else previous.recentTrack.durationMs
        val updatedTrack = previous.recentTrack.copy(
            positionMs = safePos,
            durationMs = safeDur,
        )
        val updatedQueue = previous.queue.map { item ->
            if (item.mediaId == updatedTrack.mediaId) updatedTrack else item
        }
        val updatedSnapshot = RecentPlaybackSnapshot(
            recentTrack = updatedTrack,
            queue = updatedQueue,
            updatedAtMs = nowWallMs,
        )
        cached = updatedSnapshot
        loaded = true
        if (shouldPersistPositionLocked(nowWallMs)) {
            persistSnapshotLocked(updatedSnapshot, nowWallMs)
        }
        updatedSnapshot
    }

    @Suppress("TooGenericExceptionCaught")
    private fun persistSnapshotLocked(snapshot: RecentPlaybackSnapshot, nowWallMs: Long) {
        try {
            storage.write(serializeSnapshot(snapshot))
            lastPersistedWallMs = nowWallMs
        } catch (err: Exception) {
            logger.warn("persistSnapshot", "Failed to persist recent playback snapshot", err)
        }
    }

    fun recordState(
        state: MediaPlaybackStateSnapshot,
        nowWallMs: Long = System.currentTimeMillis(),
    ): RecentPlaybackSnapshot? = synchronized(lock) {
        val cleanTitle = state.title.trim()
        if (cleanTitle.isEmpty()) return load()
        val mediaId = state.mediaId.trim().ifEmpty {
            buildFallbackMediaId(cleanTitle, state.artist, state.album)
        }
        val previousSnapshot = load()
        val effectiveQueueKey = if (state.queueProvided || state.queue.isNotEmpty()) {
            "provided:${state.queueProvided}:${buildQueueStructuralFingerprint(state.queue)}"
        } else {
            "omitted"
        }
        val incomingFingerprint = buildString {
            append(mediaId).append('|')
            append(cleanTitle).append('|')
            append(state.artist.trim()).append('|')
            append(state.album.trim()).append('|')
            append(state.coverProvided).append('|')
            append(state.coverUrl.trim()).append('|')
            append(state.durationMs.coerceAtLeast(0L)).append('|')
            append(state.requiresNetwork).append('|')
            append(effectiveQueueKey)
        }

        if (previousSnapshot != null &&
            isPositionOnlyUpdateLocked(previousSnapshot, mediaId, cleanTitle, state, incomingFingerprint)
        ) {
            val safePos = state.positionMs.coerceAtLeast(0L)
            val updatedTrack = previousSnapshot.recentTrack.copy(positionMs = safePos)
            val updatedQueue = previousSnapshot.queue.map { item ->
                if (item.mediaId == updatedTrack.mediaId) updatedTrack else item
            }
            val updatedSnapshot = RecentPlaybackSnapshot(
                recentTrack = updatedTrack,
                queue = updatedQueue,
                updatedAtMs = nowWallMs,
            )
            cached = updatedSnapshot
            loaded = true
            if (shouldPersistPositionLocked(nowWallMs)) {
                persistSnapshotLocked(updatedSnapshot, nowWallMs)
            }
            return updatedSnapshot
        }

        val existingCoverByMediaId = HashMap<String, String>()
        if (previousSnapshot != null) {
            for (existing in previousSnapshot.queue) {
                val sanitized = sanitizeCoverUrl(existing.coverUrl, inlineCoverPersister)
                if (sanitized.isNotEmpty()) {
                    existingCoverByMediaId[existing.mediaId] = sanitized
                }
            }
            val recentCover = sanitizeCoverUrl(previousSnapshot.recentTrack.coverUrl, inlineCoverPersister)
            if (recentCover.isNotEmpty()) {
                existingCoverByMediaId[previousSnapshot.recentTrack.mediaId] = recentCover
            }
        }
        fun resolveCoverUrl(targetMediaId: String, incomingCoverUrl: String): String {
            val sanitized = sanitizeCoverUrl(incomingCoverUrl, inlineCoverPersister)
            if (sanitized.isNotEmpty()) return sanitized
            return existingCoverByMediaId[targetMediaId].orEmpty()
        }

        val incomingTrackCover = if (state.coverProvided) state.coverUrl else ""
        val track = RecentPlaybackTrack(
            mediaId = mediaId,
            title = cleanTitle,
            artist = state.artist.trim(),
            album = state.album.trim(),
            coverUrl = resolveCoverUrl(mediaId, incomingTrackCover),
            durationMs = state.durationMs.coerceAtLeast(0L),
            positionMs = state.positionMs.coerceAtLeast(0L),
            requiresNetwork = state.requiresNetwork,
        )
        val updatedQueue = if (state.queue.isNotEmpty()) {
            val seenIds = LinkedHashSet<String>()
            buildList {
                for (rawItem in state.queue) {
                    if (size >= MAX_QUEUE_ITEMS) break
                    val itemTitle = rawItem.title.trim()
                    if (itemTitle.isEmpty()) continue
                    val itemMediaId = rawItem.mediaId.trim().ifEmpty {
                        buildFallbackMediaId(itemTitle, rawItem.artist, rawItem.album)
                    }
                    if (!seenIds.add(itemMediaId)) continue
                    val sanitizedItem = if (itemMediaId == track.mediaId) {
                        track
                    } else {
                        RecentPlaybackTrack(
                            mediaId = itemMediaId,
                            title = itemTitle,
                            artist = rawItem.artist.trim(),
                            album = rawItem.album.trim(),
                            coverUrl = resolveCoverUrl(itemMediaId, rawItem.coverUrl),
                            durationMs = rawItem.durationMs.coerceAtLeast(0L),
                            positionMs = rawItem.positionMs.coerceAtLeast(0L),
                            requiresNetwork = rawItem.requiresNetwork,
                        )
                    }
                    add(sanitizedItem)
                }
                if (!seenIds.contains(track.mediaId)) {
                    if (size >= MAX_QUEUE_ITEMS && isNotEmpty()) {
                        removeAt(lastIndex)
                    }
                    add(0, track)
                }
            }
        } else if (state.queueProvided) {
            emptyList()
        } else {
            val previousQueue = previousSnapshot?.queue.orEmpty()
            buildList {
                add(track)
                for (existing in previousQueue) {
                    if (existing.mediaId != track.mediaId && size < MAX_QUEUE_ITEMS) {
                        add(existing)
                    }
                }
            }
        }
        val snapshot = RecentPlaybackSnapshot(
            recentTrack = track,
            queue = updatedQueue,
            updatedAtMs = nowWallMs,
        )
        cached = snapshot
        loaded = true
        lastStructuralFingerprint = incomingFingerprint
        persistSnapshotLocked(snapshot, nowWallMs)
        return snapshot
    }

    @Suppress("TooGenericExceptionCaught")
    fun clear() = synchronized(lock) {
        cached = null
        loaded = true
        lastStructuralFingerprint = null
        lastPersistedWallMs = 0L
        try {
            storage.clear()
        } catch (err: Exception) {
            logger.warn("clear", "Failed to clear persisted recent playback snapshot", err)
        }
    }

    private fun serializeSnapshot(snapshot: RecentPlaybackSnapshot): String {
        val root = JSONObject()
        root.put("updatedAtMs", snapshot.updatedAtMs)
        root.put("recentTrack", serializeTrack(snapshot.recentTrack))
        val queueArray = JSONArray()
        for (item in snapshot.queue.take(MAX_QUEUE_ITEMS)) {
            queueArray.put(serializeTrack(item))
        }
        root.put("queue", queueArray)
        return root.toString()
    }

    private fun serializeTrack(track: RecentPlaybackTrack): JSONObject = JSONObject().apply {
        put("mediaId", track.mediaId)
        put("title", track.title)
        put("artist", track.artist)
        put("album", track.album)
        put("coverUrl", track.coverUrl)
        put("durationMs", track.durationMs)
        put("positionMs", track.positionMs)
        put("requiresNetwork", track.requiresNetwork)
    }

    @Suppress("TooGenericExceptionCaught")
    private fun parseSnapshot(raw: String?): RecentPlaybackSnapshot? {
        if (raw.isNullOrBlank()) return null
        return try {
            val root = JSONObject(raw)
            val recentObj = root.optJSONObject("recentTrack") ?: return null
            val recent = parseTrack(recentObj) ?: return null
            val queueArray = root.optJSONArray("queue")
            val queue = if (queueArray != null) {
                buildList {
                    for (i in 0 until minOf(queueArray.length(), MAX_QUEUE_ITEMS)) {
                        val obj = queueArray.optJSONObject(i) ?: continue
                        parseTrack(obj)?.let { add(it) }
                    }
                }
            } else {
                listOf(recent)
            }
            RecentPlaybackSnapshot(
                recentTrack = recent,
                queue = queue,
                updatedAtMs = root.optLong("updatedAtMs", 0L),
            )
        } catch (err: Exception) {
            logger.warn("parseSnapshot", "Failed to parse persisted recent playback snapshot", err)
            null
        }
    }

    private fun parseTrack(obj: JSONObject): RecentPlaybackTrack? {
        val title = obj.optString("title", "").trim()
        if (title.isEmpty()) return null
        val artist = obj.optString("artist", "").trim()
        val album = obj.optString("album", "").trim()
        val mediaId = obj.optString("mediaId", "").trim().ifEmpty {
            buildFallbackMediaId(title, artist, album)
        }
        return RecentPlaybackTrack(
            mediaId = mediaId,
            title = title,
            artist = artist,
            album = album,
            coverUrl = obj.optString("coverUrl", "").trim(),
            durationMs = obj.optLong("durationMs", 0L).coerceAtLeast(0L),
            positionMs = obj.optLong("positionMs", 0L).coerceAtLeast(0L),
            requiresNetwork = obj.optBoolean("requiresNetwork", true),
        )
    }
}
