package top.izuna.foliamajor.android.local

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

// AndroidLocalLibraryHelper 纯 JVM 单元测试：表驱动覆盖 8 个零引用纯函数与 FoliaIgnoreMatcher.getDecision 三态契约。
class AndroidLocalLibraryHelperTest {

    @Test
    fun guessMimeTypeCoversAllExtensionsCaseHandlingAndFallbackStripping() {
        val extensionCases = listOf(
            "song.mp3" to "audio/mpeg",
            "track.FLAC" to "audio/flac",
            "  voice.M4a  " to "audio/mp4",
            "sample.wav" to "audio/wav",
            "loop.ogg" to "audio/ogg",
            "stream.opus" to "audio/opus",
            "clip.aac" to "audio/aac",
            "cover.png" to "image/png",
            "art.jpg" to "image/jpeg",
            "art.JpEg" to "image/jpeg",
            "thumb.webp" to "image/webp",
        )
        for ((fileName, expected) in extensionCases) {
            assertEquals("fileName=$fileName", expected, AndroidLocalLibraryHelper.guessMimeType(fileName))
        }

        assertEquals(
            "audio/mp4",
            AndroidLocalLibraryHelper.guessMimeType("unknown.bin", "audio/mp4; codecs=mp4a.40.2"),
        )
        assertEquals(
            "image/png",
            AndroidLocalLibraryHelper.guessMimeType(null, "  IMAGE/PNG ; charset=utf-8 "),
        )
        assertEquals(
            "application/octet-stream",
            AndroidLocalLibraryHelper.guessMimeType("unknown.bin", "application/octet-stream"),
        )
        assertEquals(
            "application/octet-stream",
            AndroidLocalLibraryHelper.guessMimeType("unknown.bin", "invalid-mime-without-slash"),
        )
        assertEquals(
            "application/octet-stream",
            AndroidLocalLibraryHelper.guessMimeType(null, null),
        )
    }

    @Test
    fun detectImageMimeTypeRecognizesPngWebpAndFallsBackToJpegOnTruncatedOrUnknownBytes() {
        val pngMagic = byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A)
        val truncatedPng = byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A)
        val webpMagic = byteArrayOf(
            0x52, 0x49, 0x46, 0x46,
            0x24, 0x00, 0x00, 0x00,
            0x57, 0x45, 0x42, 0x50,
        )
        val truncatedWebp = webpMagic.copyOf(11)
        val riffWave = byteArrayOf(
            0x52, 0x49, 0x46, 0x46,
            0x24, 0x00, 0x00, 0x00,
            0x57, 0x41, 0x56, 0x45,
        )
        val jpegMagic = byteArrayOf(0xFF.toByte(), 0xD8.toByte(), 0xFF.toByte(), 0xE0.toByte())

        assertEquals("image/png", AndroidLocalLibraryHelper.detectImageMimeType(pngMagic))
        assertEquals("image/jpeg", AndroidLocalLibraryHelper.detectImageMimeType(truncatedPng))
        assertEquals("image/webp", AndroidLocalLibraryHelper.detectImageMimeType(webpMagic))
        assertEquals("image/jpeg", AndroidLocalLibraryHelper.detectImageMimeType(truncatedWebp))
        assertEquals("image/jpeg", AndroidLocalLibraryHelper.detectImageMimeType(riffWave))
        assertEquals("image/jpeg", AndroidLocalLibraryHelper.detectImageMimeType(jpegMagic))
        assertEquals("image/jpeg", AndroidLocalLibraryHelper.detectImageMimeType(ByteArray(0)))
    }

    @Test
    fun encodeQueryParamRfc3986EncodesSpaceAsPercent20AndPreservesUtf8() {
        assertEquals("hello%20world", AndroidLocalLibraryHelper.encodeQueryParamRfc3986("hello world"))
        assertEquals("a%2Bb%20c%2Fd", AndroidLocalLibraryHelper.encodeQueryParamRfc3986("a+b c/d"))
        assertEquals("%E9%9F%B3%E4%B9%90%202026", AndroidLocalLibraryHelper.encodeQueryParamRfc3986("音乐 2026"))
        assertEquals("primary%3AMusic%2FAlbum", AndroidLocalLibraryHelper.encodeQueryParamRfc3986("primary:Music/Album"))
    }

    @Test
    fun stagedExternalAudioIdValidationAndUriBuilderEnforceFormatContract() {
        val validIds = listOf(
            "abcd1234",
            "A1_b2-C3_d4",
            "a".repeat(64),
        )
        for (id in validIds) {
            assertTrue("valid id=$id", AndroidLocalLibraryHelper.isValidStagedExternalAudioId(id))
            assertEquals(
                "${AndroidLocalLibraryHelper.EXTERNAL_AUDIO_STAGED_URI_PREFIX}$id",
                AndroidLocalLibraryHelper.buildStagedExternalAudioUri(id),
            )
        }

        val invalidIds = listOf(
            null,
            "",
            "   ",
            "abc1234",
            "a".repeat(65),
            "bad/id1234",
            "bad..id1234",
            "bad id1234",
            "bad%20id12",
            "bad\u0000id12",
        )
        for (id in invalidIds) {
            assertFalse("invalid id=$id", AndroidLocalLibraryHelper.isValidStagedExternalAudioId(id))
        }

        for (badId in listOf("", "short", "bad/id1234", "a".repeat(65))) {
            val thrown = runCatching { AndroidLocalLibraryHelper.buildStagedExternalAudioUri(badId) }.exceptionOrNull()
            assertTrue("expected IllegalArgumentException for $badId", thrown is IllegalArgumentException)
        }
    }

    @Test
    fun decodePercentDecodesValidUtf8HexAndPassesThroughInvalidOrTruncatedSequences() {
        assertEquals(
            "primary:Music/专辑/01 曲目.flac",
            AndroidLocalLibraryHelper.decodePercent("primary%3AMusic%2F%E4%B8%93%E8%BE%91%2F01%20%E6%9B%B2%E7%9B%AE.flac"),
        )
        assertEquals("../secret", AndroidLocalLibraryHelper.decodePercent("%2e%2e%2fsecret"))
        assertEquals("keep%ZZliteral", AndroidLocalLibraryHelper.decodePercent("keep%ZZliteral"))
        assertEquals("trailing%2", AndroidLocalLibraryHelper.decodePercent("trailing%2"))
        assertEquals("trailing%", AndroidLocalLibraryHelper.decodePercent("trailing%"))
        assertEquals("mix ok%2Gbad%F", AndroidLocalLibraryHelper.decodePercent("mix%20ok%2Gbad%F"))
    }

    @Test
    fun parseSafDocumentUriAcceptsValidFourSegmentUriAndRejectsTraversalOrControlChars() {
        val validUri = "content://com.android.externalstorage.documents/tree/primary%3AMusic/document/primary%3AMusic%2FAlbum%2F01%20Track.flac"
        val parsed = AndroidLocalLibraryHelper.parseSafDocumentUri(validUri)
        assertNotNull(parsed)
        assertEquals("com.android.externalstorage.documents", parsed?.authority)
        assertEquals("primary:Music", parsed?.treeDocumentId)
        assertEquals("primary:Music/Album/01 Track.flac", parsed?.documentId)

        val rejectedUris = listOf(
            null,
            "",
            "   ",
            "file:///tree/primary%3AMusic/document/primary%3AMusic%2Fa.mp3",
            "https://example.com/tree/primary%3AMusic/document/primary%3AMusic%2Fa.mp3",
            "content:///tree/primary%3AMusic/document/primary%3AMusic%2Fa.mp3",
            "content://com.android.externalstorage.documents/tree/primary%3AMusic",
            "content://com.android.externalstorage.documents/tree/primary%3AMusic/document/a/extra",
            "content://com.android.externalstorage.documents/root/primary%3AMusic/document/a",
            "content://com.android.externalstorage.documents/tree/primary%3AMusic/children/a",
            "content://com.android.externalstorage.documents/tree/primary%3AMusic/document/..",
            "content://com.android.externalstorage.documents/tree/primary%3AMusic/document/primary%3AMusic%2F..%2Fsecret.mp3",
            "content://com.android.externalstorage.documents/tree/primary%3AMusic/document/primary%3AMusic%2F%2e%2e%2Fsecret.mp3",
            "content://com.android.externalstorage.documents/tree/primary%3AMusic/document/primary%3AMusic%5c..%5csecret.mp3",
            "content://com.android.externalstorage.documents/tree/..%2Fescape/document/primary%3AMusic%2Fa.mp3",
            "content://com.android.externalstorage.documents/tree/primary%3AMusic/document/primary%3AMusic%2Fa%00.mp3",
            "content://com.android.externalstorage.documents/tree/primary%3AMusic/document/primary%3AMusic%2Fa%0a.mp3",
            "content://com.android.externalstorage.documents/tree/primary%3AMu%1fsic/document/primary%3AMusic%2Fa.mp3",
            "content://com.android.externalstorage.documents/tree/%20%20/document/primary%3AMusic%2Fa.mp3",
        )
        for (badUri in rejectedUris) {
            assertNull("expected null for $badUri", AndroidLocalLibraryHelper.parseSafDocumentUri(badUri))
        }
    }

    @Test
    fun fallbackDisplayNameFromTreeIdHandlesEmptyColonFallbackAndNestedPaths() {
        val cases = listOf(
            null to "Music",
            "" to "Music",
            "   " to "Music",
            "primary:" to "primary",
            "1234-5678:/" to "1234-5678",
            ":" to "Storage",
            ":///" to "Storage",
            "primary:Music" to "Music",
            "primary:Music/Lossless/OST/" to "OST",
            "downloads/albums/ambient" to "ambient",
        )
        for ((treeDocId, expected) in cases) {
            assertEquals("treeDocId=$treeDocId", expected, AndroidLocalLibraryHelper.fallbackDisplayNameFromTreeId(treeDocId))
        }
    }

    @Test
    fun foliaIgnoreMatcherGetDecisionEnforcesTriStateNullTrueFalseContract() {
        val matcher = FoliaIgnoreMatcher.create(
            contents = """
                # comment line
                *.tmp
                !keep.tmp
                drafts/
                /root-only.mp3
            """.trimIndent(),
            baseDirectory = "Music/Library",
        )

        // Outside baseDirectory or equal to baseDirectory -> null
        assertNull(matcher.getDecision("Other/test.tmp", isDirectory = false))
        assertNull(matcher.getDecision("Music/Library", isDirectory = true))
        assertNull(matcher.getDecision("Music/Library/", isDirectory = true))

        // Inside baseDirectory with no matching rule -> null
        assertNull(matcher.getDecision("Music/Library/Album/song.flac", isDirectory = false))

        // Positive match -> true
        assertEquals(true, matcher.getDecision("Music/Library/Album/cache.tmp", isDirectory = false))

        // Negated rule overriding positive rule -> false
        assertEquals(false, matcher.getDecision("Music/Library/Album/keep.tmp", isDirectory = false))

        // Directory-only rule skips files (null) and matches directories (true)
        assertNull(matcher.getDecision("Music/Library/drafts", isDirectory = false))
        assertEquals(true, matcher.getDecision("Music/Library/drafts", isDirectory = true))

        // Anchored rule matches only direct child under baseDirectory
        assertEquals(true, matcher.getDecision("Music/Library/root-only.mp3", isDirectory = false))
        assertNull(matcher.getDecision("Music/Library/Sub/root-only.mp3", isDirectory = false))
    }
}
