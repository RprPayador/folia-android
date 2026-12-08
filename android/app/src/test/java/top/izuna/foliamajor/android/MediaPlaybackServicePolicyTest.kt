package top.izuna.foliamajor.android

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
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
    fun artworkHostAllowlistRemainsStrictHttpsNeteaseOnly() {
        assertTrue(MediaPlaybackService.isAllowedArtworkUrl("https://p1.music.126.net/cover.jpg"))
        assertFalse(MediaPlaybackService.isAllowedArtworkUrl("http://p1.music.126.net/cover.jpg"))
        assertFalse(MediaPlaybackService.isAllowedArtworkUrl("https://evil.example.com/cover.jpg"))
    }
}
