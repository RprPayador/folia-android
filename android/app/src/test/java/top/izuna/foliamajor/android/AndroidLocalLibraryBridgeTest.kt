package top.izuna.foliamajor.android

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import top.izuna.foliamajor.android.local.AndroidLocalLibraryHelper
import top.izuna.foliamajor.android.local.AndroidLocalMediaProxy
import top.izuna.foliamajor.android.local.ByteRangeResult
import top.izuna.foliamajor.android.local.FoliaIgnoreMatcher
import top.izuna.foliamajor.android.local.LocalFileKind
import top.izuna.foliamajor.android.local.LocalMediaDataSource
import top.izuna.foliamajor.android.local.LocalMediaFileMeta
import top.izuna.foliamajor.android.local.OpenedLocalMediaStream
import top.izuna.foliamajor.android.local.RangedInputStream
import top.izuna.foliamajor.android.netease.NeteaseBridge
import java.io.ByteArrayInputStream
import java.net.URLEncoder
import java.nio.charset.StandardCharsets
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

class AndroidLocalLibraryBridgeTest {

    private class FakeLocalMediaDataSource(
        private val authorizedTrees: Set<String>,
        private val files: Map<String, Pair<LocalMediaFileMeta, ByteArray>>,
        private val embeddedCovers: Map<String, ByteArray> = emptyMap(),
    ) : LocalMediaDataSource {
        val openStreamCalls = AtomicInteger(0)

        override fun getAuthorizedTreeUris(): Set<String> = authorizedTrees

        override fun queryFileMeta(documentUri: String): LocalMediaFileMeta? =
            files[documentUri]?.first

        override fun openStream(documentUri: String, startOffset: Long): OpenedLocalMediaStream? {
            openStreamCalls.incrementAndGet()
            val bytes = files[documentUri]?.second ?: return null
            return OpenedLocalMediaStream(
                stream = ByteArrayInputStream(bytes),
                alreadyPositioned = false,
            )
        }

        override fun extractEmbeddedCover(documentUri: String): ByteArray? =
            embeddedCovers[documentUri]
    }

    @Test
    fun classifiesAudioLyricsCoversAndIgnoreFiles() {
        assertEquals(LocalFileKind.AUDIO, AndroidLocalLibraryHelper.classifyFileKind("01 - Track.flac"))
        assertEquals(LocalFileKind.AUDIO, AndroidLocalLibraryHelper.classifyFileKind("song.MP3"))
        assertEquals(LocalFileKind.AUDIO, AndroidLocalLibraryHelper.classifyFileKind("voice.m4a"))
        assertEquals(LocalFileKind.AUDIO, AndroidLocalLibraryHelper.classifyFileKind("master.wav"))
        assertEquals(LocalFileKind.AUDIO, AndroidLocalLibraryHelper.classifyFileKind("stream.opus"))
        assertEquals(LocalFileKind.LYRIC, AndroidLocalLibraryHelper.classifyFileKind("01 - Track.lrc"))
        assertEquals(LocalFileKind.LYRIC, AndroidLocalLibraryHelper.classifyFileKind("01 - Track.ttml"))
        assertEquals(LocalFileKind.LYRIC, AndroidLocalLibraryHelper.classifyFileKind("01 - Track.qrc"))
        assertEquals(LocalFileKind.TRANSLATION_LYRIC, AndroidLocalLibraryHelper.classifyFileKind("01 - Track.t.lrc"))
        assertEquals(LocalFileKind.TRANSLATION_LYRIC, AndroidLocalLibraryHelper.classifyFileKind("01 - Track.t.vtt"))
        assertEquals(LocalFileKind.COVER, AndroidLocalLibraryHelper.classifyFileKind("cover.jpg"))
        assertEquals(LocalFileKind.COVER, AndroidLocalLibraryHelper.classifyFileKind("Cover.PNG"))
        assertEquals(LocalFileKind.IGNORE_FILE, AndroidLocalLibraryHelper.classifyFileKind(".foliaignore"))
        assertEquals(LocalFileKind.OTHER, AndroidLocalLibraryHelper.classifyFileKind("readme.txt"))
        assertTrue(AndroidLocalLibraryHelper.isSupportedAudioFileName("demo.aac"))
        assertFalse(AndroidLocalLibraryHelper.isSupportedAudioFileName("notes.pdf"))
    }

    @Test
    fun normalizesPathsAndRejectsTraversal() {
        assertEquals("Music/Album/01.flac", AndroidLocalLibraryHelper.normalizeRelativePath("./Music\\Album//01.flac"))
        assertEquals("Music/Disc 1/02.mp3", AndroidLocalLibraryHelper.buildRelativePath("Music", listOf("Disc 1", "02.mp3")))
        assertEquals(3, AndroidLocalLibraryHelper.parsePositiveTrackIndex("3/12"))
        assertEquals(1, AndroidLocalLibraryHelper.parsePositiveTrackIndex("01"))
        assertNull(AndroidLocalLibraryHelper.parsePositiveTrackIndex("0"))
        assertNull(AndroidLocalLibraryHelper.parsePositiveTrackIndex("abc"))

        try {
            AndroidLocalLibraryHelper.normalizeRelativePath("Music/../../etc/passwd")
            fail("Expected IllegalArgumentException for path traversal")
        } catch (_: IllegalArgumentException) {
            // Expected
        }
    }

    @Test
    fun foliaIgnoreMatcherHandlesCommentsNegationDirectoriesAndGlobs() {
        val rootMatcher = FoliaIgnoreMatcher.create(
            """
            # Ignore podcasts and temp wavs
            Podcasts/
            *.wav
            !keep.wav
            **/bonus/*.mp3
            """.trimIndent(),
        )
        assertEquals(4, rootMatcher.ruleCount)
        assertTrue(FoliaIgnoreMatcher.isIgnoredByMatchers(listOf(rootMatcher), "Podcasts", isDirectory = true))
        assertFalse(FoliaIgnoreMatcher.isIgnoredByMatchers(listOf(rootMatcher), "Podcasts", isDirectory = false))
        assertTrue(FoliaIgnoreMatcher.isIgnoredByMatchers(listOf(rootMatcher), "Album/demo.wav", isDirectory = false))
        assertFalse(FoliaIgnoreMatcher.isIgnoredByMatchers(listOf(rootMatcher), "Album/keep.wav", isDirectory = false))
        assertTrue(FoliaIgnoreMatcher.isIgnoredByMatchers(listOf(rootMatcher), "Disc1/bonus/extra.mp3", isDirectory = false))
        assertFalse(FoliaIgnoreMatcher.isIgnoredByMatchers(listOf(rootMatcher), "Disc1/main/track.flac", isDirectory = false))

        val nestedMatcher = FoliaIgnoreMatcher.create("draft.mp3", baseDirectory = "Album")
        assertTrue(FoliaIgnoreMatcher.isIgnoredByMatchers(listOf(rootMatcher, nestedMatcher), "Album/draft.mp3", isDirectory = false))
        assertFalse(FoliaIgnoreMatcher.isIgnoredByMatchers(listOf(rootMatcher, nestedMatcher), "Other/draft.mp3", isDirectory = false))
    }

    @Test
    fun safUriContainmentStrictlyValidatesAuthorizedTreeScope() {
        val treeUri = "content://com.android.externalstorage.documents/tree/primary%3AMusic"
        val authorized = setOf(treeUri)

        // Valid child document inside authorized tree
        val validDoc = "content://com.android.externalstorage.documents/tree/primary%3AMusic/document/primary%3AMusic%2FAlbum%2F01.flac"
        assertTrue(AndroidLocalLibraryHelper.isDocumentUriWithinTree(treeUri, validDoc, authorized))

        // Lowercase percent-encoding still matches canonical tree ID
        val lowerEncodedDoc = "content://com.android.externalstorage.documents/tree/primary%3aMusic/document/primary%3aMusic%2f01.flac"
        assertTrue(AndroidLocalLibraryHelper.isDocumentUriWithinTree(treeUri, lowerEncodedDoc, authorized))

        // Sibling directory prefix escape (primary:Music2 vs primary:Music) must be rejected
        val siblingEscape = "content://com.android.externalstorage.documents/tree/primary%3AMusic/document/primary%3AMusic2%2Fsecret.mp3"
        assertFalse(AndroidLocalLibraryHelper.isDocumentUriWithinTree(treeUri, siblingEscape, authorized))

        // Parent traversal segment must be rejected
        val traversalDoc = "content://com.android.externalstorage.documents/tree/primary%3AMusic/document/primary%3AMusic%2F..%2FDownloads%2Fsecret.mp3"
        assertFalse(AndroidLocalLibraryHelper.isDocumentUriWithinTree(treeUri, traversalDoc, authorized))

        // Unauthorized tree URI must be rejected
        val otherTree = "content://com.android.externalstorage.documents/tree/primary%3ADownloads"
        val otherDoc = "content://com.android.externalstorage.documents/tree/primary%3ADownloads/document/primary%3ADownloads%2Fa.mp3"
        assertFalse(AndroidLocalLibraryHelper.isDocumentUriWithinTree(otherTree, otherDoc, authorized))

        // Non-content scheme must be rejected
        assertFalse(AndroidLocalLibraryHelper.isDocumentUriWithinTree("file:///sdcard/Music", "file:///sdcard/Music/a.mp3", setOf("file:///sdcard/Music")))

        // Authority mismatch must be rejected
        val mismatchAuthDoc = "content://com.evil.provider/tree/primary%3AMusic/document/primary%3AMusic%2Fa.mp3"
        assertFalse(AndroidLocalLibraryHelper.isDocumentUriWithinTree(treeUri, mismatchAuthDoc, authorized))

        // Volume root tree (trailing colon) allows direct child files
        val rootTree = "content://com.android.externalstorage.documents/tree/primary%3A"
        val rootChildDoc = "content://com.android.externalstorage.documents/tree/primary%3A/document/primary%3Asong.mp3"
        assertTrue(AndroidLocalLibraryHelper.isDocumentUriWithinTree(rootTree, rootChildDoc, setOf(rootTree)))
    }

    @Test
    fun parsesHttpByteRangesAccurately() {
        assertEquals(ByteRangeResult.Full, AndroidLocalLibraryHelper.parseByteRange(null, 100L))
        assertEquals(
            ByteRangeResult.Partial(0L, 9L, 10L, "bytes 0-9/100"),
            AndroidLocalLibraryHelper.parseByteRange("bytes=0-9", 100L),
        )
        assertEquals(
            ByteRangeResult.Partial(90L, 99L, 10L, "bytes 90-99/100"),
            AndroidLocalLibraryHelper.parseByteRange("bytes=90-", 100L),
        )
        assertEquals(
            ByteRangeResult.Partial(80L, 99L, 20L, "bytes 80-99/100"),
            AndroidLocalLibraryHelper.parseByteRange("bytes=-20", 100L),
        )
        assertEquals(
            ByteRangeResult.Partial(95L, 99L, 5L, "bytes 95-99/100"),
            AndroidLocalLibraryHelper.parseByteRange("bytes=95-9999", 100L),
        )
        assertEquals(
            ByteRangeResult.Unsatisfiable(100L),
            AndroidLocalLibraryHelper.parseByteRange("bytes=100-110", 100L),
        )
        assertEquals(
            ByteRangeResult.Unsatisfiable(100L),
            AndroidLocalLibraryHelper.parseByteRange("bytes=50-10", 100L),
        )
        assertEquals(
            ByteRangeResult.Unsatisfiable(100L),
            AndroidLocalLibraryHelper.parseByteRange("bytes=0-1, 5-6", 100L),
        )
        assertEquals(
            ByteRangeResult.Unsatisfiable(0L),
            AndroidLocalLibraryHelper.parseByteRange("bytes=0-1", 0L),
        )
    }

    @Test
    fun rangedInputStreamSlicesExactBytesAndClosesExtraResource() {
        val payload = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ".toByteArray(StandardCharsets.UTF_8)
        val closed = AtomicBoolean(false)
        val extra = AutoCloseable { closed.set(true) }

        val sliced = RangedInputStream(
            delegate = ByteArrayInputStream(payload),
            startOffset = 10L,
            maxBytes = 6L,
            alreadyPositioned = false,
            extraCloseable = extra,
        ).use { it.readBytes() }

        assertEquals("ABCDEF", String(sliced, StandardCharsets.UTF_8))
        assertTrue(closed.get())
    }

    @Test
    fun webViewClientLocalMediaProxyHandlesRangeStreamingSecurityAndCovers() {
        val treeUri = "content://com.android.externalstorage.documents/tree/primary%3AMusic"
        val docUri = "content://com.android.externalstorage.documents/tree/primary%3AMusic/document/primary%3AMusic%2Ftrack.flac"
        val payload = "FLAC_HEADER_0123456789_PAYLOAD".toByteArray(StandardCharsets.UTF_8)
        val pngCover = byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x01, 0x02)

        val dataSource = FakeLocalMediaDataSource(
            authorizedTrees = setOf(treeUri),
            files = mapOf(
                docUri to (LocalMediaFileMeta(payload.size.toLong(), "audio/flac", "track.flac") to payload),
            ),
            embeddedCovers = mapOf(docUri to pngCover),
        )
        val proxy = AndroidLocalMediaProxy(dataSource)
        val neteaseBridge = NeteaseBridge(httpClient = FoliaHttpClients.neteaseClient())

        val query = AndroidLocalLibraryHelper.buildLocalMediaUrl(treeUri, docUri, "audio").substringAfter('?')
        assertTrue(query.contains("${AndroidLocalLibraryHelper.QUERY_PARAM_TREE_URI}="))
        assertTrue(query.contains("${AndroidLocalLibraryHelper.QUERY_PARAM_DOCUMENT_URI}="))
        assertFalse(query.contains("docUri="))

        // 1. OPTIONS preflight
        val optionsRes = FoliaBridgeWebViewClient.interceptLocalRequest(
            host = "localhost",
            path = FoliaBridgeWebViewClient.LOCAL_MEDIA_PROXY_PATH,
            method = "OPTIONS",
            encodedQuery = query,
            targetUrlParam = null,
            requestHeaders = mapOf("Origin" to "https://localhost"),
            neteaseBridge = neteaseBridge,
            sourceHttpProxy = null,
            localMediaProxy = proxy,
        )
        assertNotNull(optionsRes)
        assertEquals(204, optionsRes!!.statusCode)
        assertEquals("https://localhost", optionsRes.headers["Access-Control-Allow-Origin"])

        // 2. HEAD request does not open stream
        val headRes = FoliaBridgeWebViewClient.interceptLocalRequest(
            host = "localhost",
            path = FoliaBridgeWebViewClient.LOCAL_MEDIA_PROXY_PATH,
            method = "HEAD",
            encodedQuery = query,
            targetUrlParam = null,
            requestHeaders = mapOf("Range" to "bytes=0-3"),
            neteaseBridge = neteaseBridge,
            sourceHttpProxy = null,
            localMediaProxy = proxy,
        )
        assertNotNull(headRes)
        assertEquals(206, headRes!!.statusCode)
        assertEquals("4", headRes.headers["Content-Length"])
        assertEquals("bytes 0-3/${payload.size}", headRes.headers["Content-Range"])
        assertEquals("bytes", headRes.headers["Accept-Ranges"])
        assertEquals(0, dataSource.openStreamCalls.get())

        // 3. GET partial Range returns 206 + exact slice
        val partialRes = FoliaBridgeWebViewClient.interceptLocalRequest(
            host = "localhost",
            path = FoliaBridgeWebViewClient.LOCAL_MEDIA_PROXY_PATH,
            method = "GET",
            encodedQuery = query,
            targetUrlParam = null,
            requestHeaders = mapOf("Range" to "bytes=12-21"),
            neteaseBridge = neteaseBridge,
            sourceHttpProxy = null,
            localMediaProxy = proxy,
        )
        assertNotNull(partialRes)
        assertEquals(206, partialRes!!.statusCode)
        assertEquals("audio/flac", partialRes.mimeType)
        assertEquals("bytes 12-21/${payload.size}", partialRes.headers["Content-Range"])
        assertEquals("10", partialRes.headers["Content-Length"])
        val partialBytes = partialRes.stream!!.use { it.readBytes() }
        assertEquals("0123456789", String(partialBytes, StandardCharsets.UTF_8))

        // 4. GET unsatisfiable Range returns 416
        val invalidRangeRes = FoliaBridgeWebViewClient.interceptLocalRequest(
            host = "localhost",
            path = FoliaBridgeWebViewClient.LOCAL_MEDIA_PROXY_PATH,
            method = "GET",
            encodedQuery = query,
            targetUrlParam = null,
            requestHeaders = mapOf("Range" to "bytes=999-1024"),
            neteaseBridge = neteaseBridge,
            sourceHttpProxy = null,
            localMediaProxy = proxy,
        )
        assertNotNull(invalidRangeRes)
        assertEquals(416, invalidRangeRes!!.statusCode)
        assertEquals("bytes */${payload.size}", invalidRangeRes.headers["Content-Range"])

        // 5. Unauthorized document returns 403 Forbidden
        val unauthQuery = "treeUri=${URLEncoder.encode("content://com.android.externalstorage.documents/tree/primary%3ASecret", "UTF-8")}&documentUri=${URLEncoder.encode(docUri, "UTF-8")}"
        val forbiddenRes = FoliaBridgeWebViewClient.interceptLocalRequest(
            host = "localhost",
            path = FoliaBridgeWebViewClient.LOCAL_MEDIA_PROXY_PATH,
            method = "GET",
            encodedQuery = unauthQuery,
            targetUrlParam = null,
            requestHeaders = emptyMap(),
            neteaseBridge = neteaseBridge,
            sourceHttpProxy = null,
            localMediaProxy = proxy,
        )
        assertNotNull(forbiddenRes)
        assertEquals(403, forbiddenRes!!.statusCode)

        // 6. Legacy/mismatched docUri query param (without canonical documentUri) returns 403 Forbidden
        val legacyQuery = "treeUri=${URLEncoder.encode(treeUri, "UTF-8")}&docUri=${URLEncoder.encode(docUri, "UTF-8")}&kind=audio"
        val legacyRes = FoliaBridgeWebViewClient.interceptLocalRequest(
            host = "localhost",
            path = FoliaBridgeWebViewClient.LOCAL_MEDIA_PROXY_PATH,
            method = "GET",
            encodedQuery = legacyQuery,
            targetUrlParam = null,
            requestHeaders = emptyMap(),
            neteaseBridge = neteaseBridge,
            sourceHttpProxy = null,
            localMediaProxy = proxy,
        )
        assertNotNull(legacyRes)
        assertEquals(403, legacyRes!!.statusCode)

        // 7. Embedded cover extraction returns 200 with detected PNG MIME
        val coverQuery = AndroidLocalLibraryHelper.buildLocalMediaUrl(treeUri, docUri, "embeddedCover").substringAfter('?')
        val coverRes = FoliaBridgeWebViewClient.interceptLocalRequest(
            host = "localhost",
            path = FoliaBridgeWebViewClient.LOCAL_MEDIA_PROXY_PATH,
            method = "GET",
            encodedQuery = coverQuery,
            targetUrlParam = null,
            requestHeaders = emptyMap(),
            neteaseBridge = neteaseBridge,
            sourceHttpProxy = null,
            localMediaProxy = proxy,
        )
        assertNotNull(coverRes)
        assertEquals(200, coverRes!!.statusCode)
        assertEquals("image/png", coverRes.mimeType)
        assertArrayEquals(pngCover, coverRes.body)

        // 8. Scan progress dispatch script contains event name and fields
        val script = FoliaAndroidPlugin.buildLocalScanProgressDispatchScript(true, "Music", 4, 12)
        assertTrue(script.contains(FoliaAndroidPlugin.LOCAL_SCAN_PROGRESS_BROWSER_EVENT))
        assertTrue(script.contains("\"completedSongs\":4"))
        assertTrue(script.contains("\"totalSongs\":12"))
    }
}
