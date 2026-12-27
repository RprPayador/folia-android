package top.izuna.foliamajor.android.media

// 纯 Kotlin 语音搜索解析与本地/队列多级匹配器，供 MediaPlaybackService 与 IncomingIntentParser 复用。
import android.app.SearchManager
import android.os.Bundle
import android.provider.MediaStore
import java.util.Locale

internal data class VoiceSearchRequest(
    val query: String,
    val mediaFocus: String? = null,
    val title: String? = null,
    val artist: String? = null,
    val album: String? = null,
) {
    val isBlank: Boolean
        get() = query.isBlank() && title.isNullOrBlank() && artist.isNullOrBlank() && album.isNullOrBlank()
}

internal object VoiceSearchQueryResolver {
    const val MAX_QUERY_LENGTH = 512

    fun parse(
        rawQuery: String?,
        extras: Bundle? = null,
    ): VoiceSearchRequest {
        val extraQuery = safeGetString(extras, SearchManager.QUERY)
        val mediaFocus = safeGetString(extras, MediaStore.EXTRA_MEDIA_FOCUS)
        val title = safeGetString(extras, MediaStore.EXTRA_MEDIA_TITLE)
        val artist = safeGetString(extras, MediaStore.EXTRA_MEDIA_ARTIST)
        val album = safeGetString(extras, MediaStore.EXTRA_MEDIA_ALBUM)
        return parse(
            rawQuery = rawQuery?.takeIf { it.isNotBlank() } ?: extraQuery,
            mediaFocus = mediaFocus,
            title = title,
            artist = artist,
            album = album,
        )
    }

    fun parse(
        rawQuery: String?,
        mediaFocus: String? = null,
        title: String? = null,
        artist: String? = null,
        album: String? = null,
    ): VoiceSearchRequest {
        val cleanFocus = normalizeField(mediaFocus)
        val cleanTitle = normalizeField(title)
        val cleanArtist = normalizeField(artist)
        val cleanAlbum = normalizeField(album)
        val directQuery = normalizeField(rawQuery)
        val resolvedQuery = directQuery ?: buildFallbackQuery(
            mediaFocus = cleanFocus,
            title = cleanTitle,
            artist = cleanArtist,
            album = cleanAlbum,
        )
        return VoiceSearchRequest(
            query = resolvedQuery.orEmpty(),
            mediaFocus = cleanFocus,
            title = cleanTitle,
            artist = cleanArtist,
            album = cleanAlbum,
        )
    }

    fun findBestLocalMatch(
        request: VoiceSearchRequest,
        queue: List<RecentPlaybackTrack>,
        recentTrack: RecentPlaybackTrack? = null,
    ): RecentPlaybackTrack? {
        if (request.isBlank) return null
        val candidates = LinkedHashMap<String, RecentPlaybackTrack>()
        for (track in queue) {
            if (track.mediaId.isNotBlank() && !candidates.containsKey(track.mediaId)) {
                candidates[track.mediaId] = track
            }
        }
        if (recentTrack != null && recentTrack.mediaId.isNotBlank() && !candidates.containsKey(recentTrack.mediaId)) {
            candidates[recentTrack.mediaId] = recentTrack
        }
        if (candidates.isEmpty()) return null

        val normQuery = normalizeForMatch(request.query)
        val normTitle = normalizeForMatch(request.title)
        val normArtist = normalizeForMatch(request.artist)
        val normAlbum = normalizeForMatch(request.album)
        val focusLower = request.mediaFocus?.lowercase(Locale.ROOT).orEmpty()
        val artistFocus = focusLower.contains("artist")
        val albumFocus = focusLower.contains("album")

        var bestTrack: RecentPlaybackTrack? = null
        var bestScore = 0
        for (track in candidates.values) {
            val score = scoreTrack(
                track = track,
                normQuery = normQuery,
                normTitle = normTitle,
                normArtist = normArtist,
                normAlbum = normAlbum,
                artistFocus = artistFocus,
                albumFocus = albumFocus,
            )
            if (score > bestScore) {
                bestScore = score
                bestTrack = track
            }
        }
        return bestTrack
    }

    private fun scoreTrack(
        track: RecentPlaybackTrack,
        normQuery: String,
        normTitle: String,
        normArtist: String,
        normAlbum: String,
        artistFocus: Boolean,
        albumFocus: Boolean,
    ): Int {
        val trackTitle = normalizeForMatch(track.title)
        val trackArtist = normalizeForMatch(track.artist)
        val trackAlbum = normalizeForMatch(track.album)
        if (trackTitle.isEmpty() && trackArtist.isEmpty() && trackAlbum.isEmpty()) return 0

        var score = 0
        if (normTitle.isNotEmpty() && trackTitle.isNotEmpty()) {
            when {
                trackTitle == normTitle -> score += 100
                trackTitle.contains(normTitle) || normTitle.contains(trackTitle) -> score += 60
            }
        }
        if (normArtist.isNotEmpty() && trackArtist.isNotEmpty()) {
            val weight = if (artistFocus) 100 else 50
            when {
                trackArtist == normArtist -> score += weight
                trackArtist.contains(normArtist) || normArtist.contains(trackArtist) -> score += weight / 2
            }
        }
        if (normAlbum.isNotEmpty() && trackAlbum.isNotEmpty()) {
            val weight = if (albumFocus) 100 else 40
            when {
                trackAlbum == normAlbum -> score += weight
                trackAlbum.contains(normAlbum) || normAlbum.contains(trackAlbum) -> score += weight / 2
            }
        }
        if (normQuery.isNotEmpty()) {
            val combinedTitleArtist = "$trackTitle $trackArtist".trim()
            val combinedArtistTitle = "$trackArtist $trackTitle".trim()
            when {
                trackTitle.isNotEmpty() && trackTitle == normQuery -> score = maxOf(score, 110)
                combinedTitleArtist == normQuery || combinedArtistTitle == normQuery -> score = maxOf(score, 120)
                artistFocus && trackArtist.isNotEmpty() && trackArtist == normQuery -> score = maxOf(score, 105)
                albumFocus && trackAlbum.isNotEmpty() && trackAlbum == normQuery -> score = maxOf(score, 105)
                trackTitle.isNotEmpty() && trackTitle.contains(normQuery) -> score = maxOf(score, 70)
                trackArtist.isNotEmpty() && trackArtist == normQuery -> score = maxOf(score, 65)
                trackAlbum.isNotEmpty() && trackAlbum == normQuery -> score = maxOf(score, 60)
                trackArtist.isNotEmpty() && trackArtist.contains(normQuery) -> score = maxOf(score, 45)
                trackAlbum.isNotEmpty() && trackAlbum.contains(normQuery) -> score = maxOf(score, 40)
                combinedTitleArtist.contains(normQuery) || combinedArtistTitle.contains(normQuery) -> score = maxOf(score, 55)
            }
        }
        return score
    }

    private fun buildFallbackQuery(
        mediaFocus: String?,
        title: String?,
        artist: String?,
        album: String?,
    ): String? {
        val focusLower = mediaFocus?.lowercase(Locale.ROOT).orEmpty()
        val parts = when {
            focusLower.contains("artist") -> listOfNotNull(artist, title)
            focusLower.contains("album") -> listOfNotNull(album, artist)
            else -> listOfNotNull(title, artist, album)
        }
        val joined = parts.joinToString(" ").trim()
        return joined.takeIf { it.isNotEmpty() }?.take(MAX_QUERY_LENGTH)
    }

    private fun normalizeField(raw: String?): String? =
        raw?.trim()?.takeIf { it.isNotEmpty() }?.take(MAX_QUERY_LENGTH)

    private fun normalizeForMatch(raw: String?): String =
        raw?.trim()?.replace(MULTI_WHITESPACE, " ")?.lowercase(Locale.ROOT).orEmpty()

    private fun safeGetString(extras: Bundle?, key: String): String? {
        if (extras == null) return null
        return try {
            extras.getString(key)
        } catch (_: Exception) {
            null
        }
    }

    private val MULTI_WHITESPACE = Regex("\\s+")
}
