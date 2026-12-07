package top.izuna.foliamajor.android.netease

import java.nio.charset.StandardCharsets
import java.security.MessageDigest

/**
 * Bounded, TTL-governed, account-fingerprinted in-memory cache for NeteaseBridge read paths.
 * Never retains raw cookies or tokens in keys: account isolation uses a truncated SHA-256 hash.
 */
class NeteaseBridgeCache(
    private val clockMs: () -> Long = { System.currentTimeMillis() },
    private val maxResponses: Int = 48,
    private val maxPlaylistTrackLists: Int = 32,
) {
    private data class TimedEntry<T>(
        val value: T,
        val expiresAtMs: Long,
    )

    private val responseCache = object : LinkedHashMap<String, TimedEntry<String>>(32, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, TimedEntry<String>>?): Boolean =
            size > maxResponses
    }

    private val playlistTrackIdsCache = object : LinkedHashMap<String, TimedEntry<List<Long>>>(16, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, TimedEntry<List<Long>>>?): Boolean =
            size > maxPlaylistTrackLists
    }

    @Synchronized
    fun getResponse(accountFp: String, key: String): String? {
        val fullKey = "$accountFp|$key"
        val entry = responseCache[fullKey] ?: return null
        if (clockMs() >= entry.expiresAtMs) {
            responseCache.remove(fullKey)
            return null
        }
        return entry.value
    }

    @Synchronized
    fun putResponse(accountFp: String, key: String, bodyJson: String, ttlMs: Long) {
        if (ttlMs <= 0L) return
        val fullKey = "$accountFp|$key"
        responseCache[fullKey] = TimedEntry(bodyJson, clockMs() + ttlMs)
    }

    @Synchronized
    fun getTrackIds(accountFp: String, playlistId: String): List<Long>? {
        val fullKey = "$accountFp|$playlistId"
        val entry = playlistTrackIdsCache[fullKey] ?: return null
        if (clockMs() >= entry.expiresAtMs) {
            playlistTrackIdsCache.remove(fullKey)
            return null
        }
        return entry.value
    }

    @Synchronized
    fun putTrackIds(accountFp: String, playlistId: String, trackIds: List<Long>, ttlMs: Long = 60_000L) {
        if (ttlMs <= 0L) return
        val fullKey = "$accountFp|$playlistId"
        playlistTrackIdsCache[fullKey] = TimedEntry(trackIds.toList(), clockMs() + ttlMs)
    }

    @Synchronized
    fun invalidateResponsePrefixes(accountFp: String, vararg prefixes: String) {
        val accountPrefix = "$accountFp|"
        val iter = responseCache.keys.iterator()
        while (iter.hasNext()) {
            val key = iter.next()
            if (!key.startsWith(accountPrefix)) continue
            val subKey = key.removePrefix(accountPrefix)
            if (prefixes.any { subKey.startsWith(it) }) {
                iter.remove()
            }
        }
    }

    @Synchronized
    fun invalidatePlaylistTrackIds(accountFp: String, playlistId: String? = null) {
        if (playlistId != null) {
            playlistTrackIdsCache.remove("$accountFp|$playlistId")
            return
        }
        val accountPrefix = "$accountFp|"
        val iter = playlistTrackIdsCache.keys.iterator()
        while (iter.hasNext()) {
            if (iter.next().startsWith(accountPrefix)) iter.remove()
        }
    }

    @Synchronized
    fun invalidateAccount(accountFp: String) {
        val accountPrefix = "$accountFp|"
        responseCache.keys.removeAll { it.startsWith(accountPrefix) }
        playlistTrackIdsCache.keys.removeAll { it.startsWith(accountPrefix) }
    }

    companion object {
        fun accountFingerprint(cookies: Map<String, String>): String {
            val musicU = cookies["MUSIC_U"]?.trim().orEmpty()
            if (musicU.isNotEmpty()) return "u:${sha256Short(musicU)}"
            val musicA = cookies["MUSIC_A"]?.trim().orEmpty()
            if (musicA.isNotEmpty()) return "a:${sha256Short(musicA)}"
            return "anon"
        }

        private fun sha256Short(input: String): String {
            val digest = MessageDigest.getInstance("SHA-256")
                .digest(input.toByteArray(StandardCharsets.UTF_8))
            val sb = StringBuilder(16)
            for (i in 0 until 8) {
                val b = digest[i].toInt() and 0xFF
                sb.append("0123456789abcdef"[b ushr 4])
                sb.append("0123456789abcdef"[b and 0x0F])
            }
            return sb.toString()
        }
    }
}
