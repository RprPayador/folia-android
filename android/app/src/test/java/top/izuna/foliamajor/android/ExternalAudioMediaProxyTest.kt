package top.izuna.foliamajor.android

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import top.izuna.foliamajor.android.local.AndroidLocalLibraryHelper
import top.izuna.foliamajor.android.local.AndroidLocalMediaProxy
import top.izuna.foliamajor.android.local.LocalMediaDataSource
import top.izuna.foliamajor.android.local.LocalMediaFileMeta
import top.izuna.foliamajor.android.local.OpenedLocalMediaStream
import java.io.ByteArrayInputStream
import java.net.URLEncoder
import java.nio.charset.StandardCharsets

class ExternalAudioMediaProxyTest {

    private class FakeDataSource(
        private val files: Map<String, Pair<LocalMediaFileMeta, ByteArray>>,
        private val covers: Map<String, ByteArray> = emptyMap(),
    ) : LocalMediaDataSource {
        override fun getAuthorizedTreeUris(): Set<String> = emptySet()

        override fun queryFileMeta(documentUri: String): LocalMediaFileMeta? = files[documentUri]?.first

        override fun openStream(documentUri: String, startOffset: Long): OpenedLocalMediaStream? {
            val bytes = files[documentUri]?.second ?: return null
            return OpenedLocalMediaStream(ByteArrayInputStream(bytes), alreadyPositioned = false)
        }

        override fun extractEmbeddedCover(documentUri: String): ByteArray? = covers[documentUri]
    }

    private fun buildExternalProxyQuery(documentUri: String, kind: String? = null): String {
        val tree = URLEncoder.encode(AndroidLocalLibraryHelper.EXTERNAL_AUDIO_TREE_URI, StandardCharsets.UTF_8.name())
        val doc = URLEncoder.encode(documentUri, StandardCharsets.UTF_8.name())
        val kindParam = if (kind != null) "&kind=$kind" else ""
        return "treeUri=$tree&documentUri=$doc$kindParam"
    }

    @Test
    fun rejectsUnauthorizedExternalAudioUriWith403AndServesAuthorizedWithRangeHeadAndCover() {
        val authorizedUri = "content://com.android.providers.media.documents/document/audio%3A101"
        val unauthorizedUri = "content://com.android.providers.media.documents/document/audio%3A999"
        val audioBytes = "0123456789ABCDEF".toByteArray(StandardCharsets.UTF_8)
        val coverBytes = byteArrayOf(0xFF.toByte(), 0xD8.toByte(), 0xFF.toByte(), 0xE0.toByte())

        val proxy = AndroidLocalMediaProxy(
            FakeDataSource(
                files = mapOf(
                    authorizedUri to (
                        LocalMediaFileMeta(
                            displayName = "track.flac",
                            mimeType = "audio/flac",
                            size = audioBytes.size.toLong(),
                        ) to audioBytes
                    ),
                    unauthorizedUri to (
                        LocalMediaFileMeta(
                            displayName = "secret.flac",
                            mimeType = "audio/flac",
                            size = audioBytes.size.toLong(),
                        ) to audioBytes
                    ),
                ),
                covers = mapOf(authorizedUri to coverBytes),
            ),
        )

        // 1) Unauthorized URI must be strictly 403 Forbidden.
        val forbidden = proxy.handleRequest("GET", buildExternalProxyQuery(unauthorizedUri), emptyMap())
        assertEquals(403, forbidden.statusCode)

        // 2) Authorize external URI for current session.
        assertTrue(proxy.authorizeExternalAudioUri(authorizedUri))
        assertTrue(proxy.isAuthorizedExternalAudioUri(authorizedUri))
        assertFalse(proxy.isAuthorizedExternalAudioUri(unauthorizedUri))

        // 3) Full GET returns 200 with full bytes.
        val fullResponse = proxy.handleRequest("GET", buildExternalProxyQuery(authorizedUri), emptyMap())
        assertEquals(200, fullResponse.statusCode)
        assertEquals("audio/flac", fullResponse.mimeType)
        assertArrayEquals(audioBytes, fullResponse.stream?.readBytes() ?: fullResponse.body)

        // 4) HEAD returns 200 with Content-Length and empty body.
        val headResponse = proxy.handleRequest("HEAD", buildExternalProxyQuery(authorizedUri), emptyMap())
        assertEquals(200, headResponse.statusCode)
        assertEquals(audioBytes.size.toString(), headResponse.headers["Content-Length"])

        // 5) Range GET returns 206 Partial Content.
        val rangeResponse = proxy.handleRequest(
            "GET",
            buildExternalProxyQuery(authorizedUri),
            mapOf("Range" to "bytes=4-9"),
        )
        assertEquals(206, rangeResponse.statusCode)
        assertEquals("bytes 4-9/16", rangeResponse.headers["Content-Range"])
        assertArrayEquals("456789".toByteArray(StandardCharsets.UTF_8), rangeResponse.stream?.readBytes() ?: rangeResponse.body)

        // 6) Embedded cover returns 200 with image bytes.
        val coverResponse = proxy.handleRequest(
            "GET",
            buildExternalProxyQuery(authorizedUri, kind = "embeddedCover"),
            emptyMap(),
        )
        assertEquals(200, coverResponse.statusCode)
        assertArrayEquals(coverBytes, coverResponse.stream?.readBytes() ?: coverResponse.body)

        // 7) Clearing session allowlist revokes access back to 403.
        proxy.clearAuthorizedExternalAudioUris()
        val revoked = proxy.handleRequest("GET", buildExternalProxyQuery(authorizedUri), emptyMap())
        assertEquals(403, revoked.statusCode)
    }

    @Test
    fun rejectsMalformedOrTraversalUrisAndEnforcesBoundedSessionAllowlist() {
        val proxy = AndroidLocalMediaProxy(FakeDataSource(emptyMap()))
        assertFalse(proxy.authorizeExternalAudioUri(""))
        assertFalse(proxy.authorizeExternalAudioUri("https://example.com/song.mp3"))
        assertFalse(proxy.authorizeExternalAudioUri("file:///sdcard/../etc/passwd"))
        assertFalse(proxy.authorizeExternalAudioUri("content://provider/../../secret"))

        // Authorize MAX + 2 URIs and verify oldest two are evicted.
        val total = AndroidLocalMediaProxy.MAX_AUTHORIZED_EXTERNAL_AUDIO_URIS + 2
        for (i in 1..total) {
            assertTrue(proxy.authorizeExternalAudioUri("content://media/audio/$i"))
        }
        assertFalse(proxy.isAuthorizedExternalAudioUri("content://media/audio/1"))
        assertFalse(proxy.isAuthorizedExternalAudioUri("content://media/audio/2"))
        assertTrue(proxy.isAuthorizedExternalAudioUri("content://media/audio/3"))
        assertTrue(proxy.isAuthorizedExternalAudioUri("content://media/audio/$total"))
    }
}
