package top.izuna.foliamajor.android.media

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject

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
) {
    companion object {
        const val MAX_QUEUE_ITEMS = 20
        private const val MAX_PERSISTED_COVER_URL_CHARS = 2048

        internal fun sanitizeCoverUrl(
            url: String,
            inlineCoverPersister: ((String) -> String?)? = null,
        ): String {
            val trimmed = url.trim()
            if (trimmed.isEmpty()) return ""
            if (MediaArtworkCache.isValidCacheKey(trimmed)) return trimmed
            if (trimmed.startsWith("data:", ignoreCase = true)) {
                if (!MediaPlaybackService.isInlineArtworkDataUrl(trimmed)) return ""
                val persistedKey = inlineCoverPersister?.invoke(trimmed)
                    ?: MediaArtworkCache.buildInlineCacheKeyFromDataUrl(trimmed)
                return if (MediaArtworkCache.isValidCacheKey(persistedKey)) persistedKey!! else ""
            }
            if (trimmed.length > MAX_PERSISTED_COVER_URL_CHARS) return ""
            return trimmed
        }

        internal fun buildFallbackMediaId(title: String, artist: String, album: String): String =
            "track:${title.trim()}|${artist.trim()}|${album.trim()}"
    }

    @Volatile
    private var cached: RecentPlaybackSnapshot? = null
    private var loaded: Boolean = false

    fun load(): RecentPlaybackSnapshot? {
        if (!loaded) {
            cached = parseSnapshot(storage.read())
            loaded = true
        }
        return cached
    }

    fun recordState(
        state: MediaPlaybackStateSnapshot,
        nowWallMs: Long = System.currentTimeMillis(),
    ): RecentPlaybackSnapshot? {
        val cleanTitle = state.title.trim()
        if (cleanTitle.isEmpty()) return load()
        val mediaId = state.mediaId.trim().ifEmpty {
            buildFallbackMediaId(cleanTitle, state.artist, state.album)
        }
        val previousSnapshot = load()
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

        val track = RecentPlaybackTrack(
            mediaId = mediaId,
            title = cleanTitle,
            artist = state.artist.trim(),
            album = state.album.trim(),
            coverUrl = resolveCoverUrl(mediaId, state.coverUrl),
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
        try {
            storage.write(serializeSnapshot(snapshot))
        } catch (_: Exception) {
            // Keep in-memory cache even if disk write fails
        }
        return snapshot
    }

    fun clear() {
        cached = null
        loaded = true
        try {
            storage.clear()
        } catch (_: Exception) {
            // Ignore storage errors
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
        } catch (_: Exception) {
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
