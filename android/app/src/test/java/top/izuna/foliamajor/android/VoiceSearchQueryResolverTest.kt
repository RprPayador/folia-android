package top.izuna.foliamajor.android

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import top.izuna.foliamajor.android.media.RecentPlaybackTrack
import top.izuna.foliamajor.android.media.VoiceSearchQueryResolver

class VoiceSearchQueryResolverTest {

    private val trackChopin = RecentPlaybackTrack(
        mediaId = "netease:101",
        title = "Nocturne Op. 9 No. 2",
        artist = "Frédéric Chopin",
        album = "Nocturnes",
        coverUrl = "",
        durationMs = 240_000L,
        positionMs = 0L,
        requiresNetwork = true,
    )

    private val trackDebussy = RecentPlaybackTrack(
        mediaId = "netease:202",
        title = "Clair de Lune",
        artist = "Claude Debussy",
        album = "Suite bergamasque",
        coverUrl = "",
        durationMs = 300_000L,
        positionMs = 0L,
        requiresNetwork = true,
    )

    private val trackLocal = RecentPlaybackTrack(
        mediaId = "local:303",
        title = "夜曲",
        artist = "周杰伦",
        album = "十一月的萧邦",
        coverUrl = "",
        durationMs = 226_000L,
        positionMs = 0L,
        requiresNetwork = false,
    )

    @Test
    fun parsesEmptyRequestWhenQueryAndStructuredExtrasAreBlank() {
        val request = VoiceSearchQueryResolver.parse(
            rawQuery = "   ",
            mediaFocus = "vnd.android.cursor.item/audio",
            title = " ",
            artist = null,
            album = "",
        )
        assertTrue(request.isBlank)
        assertEquals("", request.query)
        assertEquals("vnd.android.cursor.item/audio", request.mediaFocus)
    }

    @Test
    fun synthesizesQueryFromStructuredMediaExtrasWhenRawQueryIsBlank() {
        val request = VoiceSearchQueryResolver.parse(
            rawQuery = null,
            mediaFocus = "vnd.android.cursor.item/audio",
            title = "  Clair de Lune ",
            artist = " Debussy ",
            album = null,
        )
        assertFalse(request.isBlank)
        assertEquals("Clair de Lune Debussy", request.query)
        assertEquals("Clair de Lune", request.title)
        assertEquals("Debussy", request.artist)
        assertNull(request.album)
    }

    @Test
    fun truncatesOversizedQueryAndExtrasToMaxLength() {
        val huge = "a".repeat(VoiceSearchQueryResolver.MAX_QUERY_LENGTH + 200)
        val request = VoiceSearchQueryResolver.parse(
            rawQuery = "  $huge  ",
            mediaFocus = huge,
            title = huge,
            artist = huge,
            album = huge,
        )
        assertEquals(VoiceSearchQueryResolver.MAX_QUERY_LENGTH, request.query.length)
        assertEquals(VoiceSearchQueryResolver.MAX_QUERY_LENGTH, request.mediaFocus?.length)
        assertEquals(VoiceSearchQueryResolver.MAX_QUERY_LENGTH, request.title?.length)
        assertEquals(VoiceSearchQueryResolver.MAX_QUERY_LENGTH, request.artist?.length)
        assertEquals(VoiceSearchQueryResolver.MAX_QUERY_LENGTH, request.album?.length)
    }

    @Test
    fun matchesQueueAndRecentTracksCaseInsensitivelyWithTitleArtistPriority() {
        val candidates = listOf(trackChopin, trackDebussy, trackLocal)

        // Exact title match (case-insensitive)
        val byTitle = VoiceSearchQueryResolver.findBestLocalMatch(
            request = VoiceSearchQueryResolver.parse(rawQuery = "clair de lune"),
            queue = candidates,
        )
        assertNotNull(byTitle)
        assertEquals("netease:202", byTitle?.mediaId)

        // Structured title + artist match
        val byStructured = VoiceSearchQueryResolver.findBestLocalMatch(
            request = VoiceSearchQueryResolver.parse(
                rawQuery = "nocturne chopin",
                title = "Nocturne",
                artist = "Chopin",
            ),
            queue = candidates,
        )
        assertEquals("netease:101", byStructured?.mediaId)

        // Artist / CJK substring match
        val byCjk = VoiceSearchQueryResolver.findBestLocalMatch(
            request = VoiceSearchQueryResolver.parse(rawQuery = "周杰伦"),
            queue = candidates,
        )
        assertEquals("local:303", byCjk?.mediaId)

        // Miss returns null
        val miss = VoiceSearchQueryResolver.findBestLocalMatch(
            request = VoiceSearchQueryResolver.parse(rawQuery = "Bohemian Rhapsody"),
            queue = candidates,
        )
        assertNull(miss)
    }
}
