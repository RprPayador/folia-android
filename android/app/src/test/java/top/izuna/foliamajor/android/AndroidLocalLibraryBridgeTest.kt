package top.izuna.foliamajor.android

import android.content.ContentResolver
import android.content.ContextWrapper
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import top.izuna.foliamajor.android.local.AndroidContentResolverMediaDataSource
import top.izuna.foliamajor.android.local.AndroidLocalLibraryHelper
import top.izuna.foliamajor.android.local.AndroidLocalMediaProxy
import top.izuna.foliamajor.android.local.ByteRangeResult
import top.izuna.foliamajor.android.local.ExternalAudioStageResult
import top.izuna.foliamajor.android.local.ExternalAudioStagingStore
import top.izuna.foliamajor.android.local.ExtractedExternalAudioMetadata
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
import java.nio.file.Files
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
    fun foliaIgnoreMatcherTreatsSquareBracketsAsLiteralsWithoutThrowing() {
        val matcher = FoliaIgnoreMatcher.create(
            """
            [2024-01] Live/
            [FLAC - 24bit]/
            [CD2-1]/
            [!]
            [unclosed
            """.trimIndent(),
        )
        assertEquals(5, matcher.ruleCount)
        assertTrue(matcher.isIgnored("[2024-01] Live", isDirectory = true))
        assertFalse(matcher.isIgnored("[2024-01] Live", isDirectory = false))
        assertFalse(matcher.isIgnored("2024-01 Live", isDirectory = true))
        assertTrue(matcher.isIgnored("Albums/[FLAC - 24bit]", isDirectory = true))
        assertTrue(matcher.isIgnored("BoxSet/[CD2-1]", isDirectory = true))
        assertTrue(matcher.isIgnored("[!]", isDirectory = false))
        assertFalse(matcher.isIgnored("a", isDirectory = false))
        assertTrue(matcher.isIgnored("Folder/[unclosed", isDirectory = false))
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
    fun safUriContainmentAllowsNonHierarchicalProvidersWhilePreservingExternalStorageGuards() {
        // 1. DownloadsProvider (msd:123 -> msf:456) uses opaque colon-prefixed IDs and must pass
        val downloadsTree = "content://com.android.providers.downloads.documents/tree/msd%3A123"
        val downloadsAudioDoc = "content://com.android.providers.downloads.documents/tree/msd%3A123/document/msf%3A456"
        val downloadsLyricDoc = "content://com.android.providers.downloads.documents/tree/msd%3A123/document/msf%3A457"
        assertTrue(
            AndroidLocalLibraryHelper.isDocumentUriWithinTree(
                downloadsTree,
                downloadsAudioDoc,
                setOf(downloadsTree),
            ),
        )

        // 2. Third-party non-hierarchical SAF providers (e.g. Nextcloud / SMB) must pass
        val nextcloudTree = "content://org.nextcloud.documents/tree/acct%3A1"
        val nextcloudDoc = "content://org.nextcloud.documents/tree/acct%3A1/document/file%3A98765"
        assertTrue(
            AndroidLocalLibraryHelper.isDocumentUriWithinTree(
                nextcloudTree,
                nextcloudDoc,
                setOf(nextcloudTree),
            ),
        )

        val smbTree = "content://com.example.smb.documents/tree/share%3Amusic"
        val smbDoc = "content://com.example.smb.documents/tree/share%3Amusic/document/opaque-id-42"
        assertTrue(
            AndroidLocalLibraryHelper.isDocumentUriWithinTree(
                smbTree,
                smbDoc,
                setOf(smbTree),
            ),
        )

        // 3. Non-hierarchical providers still reject unauthorized tree, authority mismatch, treeId mismatch, and traversal
        val otherDownloadsTree = "content://com.android.providers.downloads.documents/tree/msd%3A999"
        val otherDownloadsDoc = "content://com.android.providers.downloads.documents/tree/msd%3A999/document/msf%3A456"
        assertFalse(
            AndroidLocalLibraryHelper.isDocumentUriWithinTree(
                otherDownloadsTree,
                otherDownloadsDoc,
                setOf(downloadsTree),
            ),
        )
        assertFalse(
            AndroidLocalLibraryHelper.isDocumentUriWithinTree(
                downloadsTree,
                "content://com.evil.provider/tree/msd%3A123/document/msf%3A456",
                setOf(downloadsTree),
            ),
        )
        assertFalse(
            AndroidLocalLibraryHelper.isDocumentUriWithinTree(
                downloadsTree,
                "content://com.android.providers.downloads.documents/tree/msd%3A999/document/msf%3A456",
                setOf(downloadsTree),
            ),
        )
        assertFalse(
            AndroidLocalLibraryHelper.isDocumentUriWithinTree(
                downloadsTree,
                "content://com.android.providers.downloads.documents/tree/msd%3A123/document/msf%3A456%2F..%2Fsecret",
                setOf(downloadsTree),
            ),
        )
        assertFalse(
            AndroidLocalLibraryHelper.isDocumentUriWithinTree(
                downloadsTree,
                "content://com.android.providers.downloads.documents/tree/msd%3A123/document/msf%3A456%00evil",
                setOf(downloadsTree),
            ),
        )

        // 4. ExternalStorageProvider (including mixed-case authority) still blocks sibling escape & traversal
        val upperExtTree = "content://COM.ANDROID.EXTERNALSTORAGE.DOCUMENTS/tree/primary%3AMusic"
        val upperSiblingEscape = "content://COM.ANDROID.EXTERNALSTORAGE.DOCUMENTS/tree/primary%3AMusic/document/primary%3AMusic2%2Fsecret.mp3"
        assertFalse(
            AndroidLocalLibraryHelper.isDocumentUriWithinTree(
                upperExtTree,
                upperSiblingEscape,
                setOf(upperExtTree),
            ),
        )

        // 5. End-to-end proxy check: DownloadsProvider audio (206), embedded cover (200), and lyric (200) succeed
        val audioPayload = "DOWNLOADS_AUDIO_PAYLOAD_12345".toByteArray(StandardCharsets.UTF_8)
        val lyricPayload = "[00:00.50]Downloads Lyric".toByteArray(StandardCharsets.UTF_8)
        val pngCover = byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x01)
        val dataSource = FakeLocalMediaDataSource(
            authorizedTrees = setOf(downloadsTree),
            files = mapOf(
                downloadsAudioDoc to (LocalMediaFileMeta(audioPayload.size.toLong(), "audio/mpeg", "song.mp3") to audioPayload),
                downloadsLyricDoc to (LocalMediaFileMeta(lyricPayload.size.toLong(), "text/plain", "song.lrc") to lyricPayload),
            ),
            embeddedCovers = mapOf(downloadsAudioDoc to pngCover),
        )
        val proxy = AndroidLocalMediaProxy(dataSource)

        val audioQuery = AndroidLocalLibraryHelper.buildLocalMediaUrl(downloadsTree, downloadsAudioDoc, "audio").substringAfter('?')
        val audioRes = proxy.handleRequest("GET", audioQuery, mapOf("Range" to "bytes=0-8"))
        assertEquals(206, audioRes.statusCode)
        assertEquals("DOWNLOADS", String(audioRes.stream!!.use { it.readBytes() }, StandardCharsets.UTF_8))

        val coverQuery = AndroidLocalLibraryHelper.buildLocalMediaUrl(downloadsTree, downloadsAudioDoc, "embeddedCover").substringAfter('?')
        val coverRes = proxy.handleRequest("GET", coverQuery, emptyMap())
        assertEquals(200, coverRes.statusCode)
        assertArrayEquals(pngCover, coverRes.body)

        val lyricQuery = AndroidLocalLibraryHelper.buildLocalMediaUrl(downloadsTree, downloadsLyricDoc, "lyric").substringAfter('?')
        val lyricRes = proxy.handleRequest("GET", lyricQuery, emptyMap())
        assertEquals(200, lyricRes.statusCode)
        assertEquals("[00:00.50]Downloads Lyric", String(lyricRes.stream!!.use { it.readBytes() }, StandardCharsets.UTF_8))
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

    @Test
    fun rangedInputStreamSkipAbsorbsWebView206DoubleSkipAndConsumesPendingSkip() {
        val payload = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ".toByteArray(StandardCharsets.UTF_8)

        // 1. alreadyPositioned = true + WebView calls skip(startOffset) before reading
        val positionedStream1 = ByteArrayInputStream(payload).apply { skip(10L) }
        val ranged1 = RangedInputStream(
            delegate = positionedStream1,
            startOffset = 10L,
            maxBytes = 6L,
            alreadyPositioned = true,
        )
        assertEquals(10L, ranged1.skip(10L))
        assertEquals("ABCDEF", String(ranged1.use { it.readBytes() }, StandardCharsets.UTF_8))

        // 2. alreadyPositioned = true + older WebView reads directly without calling skip()
        val positionedStream2 = ByteArrayInputStream(payload).apply { skip(10L) }
        val ranged2 = RangedInputStream(
            delegate = positionedStream2,
            startOffset = 10L,
            maxBytes = 6L,
            alreadyPositioned = true,
        )
        assertEquals("ABCDEF", String(ranged2.use { it.readBytes() }, StandardCharsets.UTF_8))

        // 3. alreadyPositioned = false + WebView calls skip(startOffset) before reading (must not double-skip)
        val ranged3 = RangedInputStream(
            delegate = ByteArrayInputStream(payload),
            startOffset = 10L,
            maxBytes = 6L,
            alreadyPositioned = false,
        )
        assertEquals(10L, ranged3.skip(10L))
        assertEquals("ABCDEF", String(ranged3.use { it.readBytes() }, StandardCharsets.UTF_8))

        // 4. Segmented skip exceeding startOffset consumes virtual skip then advances into slice body
        val positionedStream4 = ByteArrayInputStream(payload).apply { skip(10L) }
        val ranged4 = RangedInputStream(
            delegate = positionedStream4,
            startOffset = 10L,
            maxBytes = 6L,
            alreadyPositioned = true,
        )
        assertEquals(0L, ranged4.skip(0L))
        assertEquals(0L, ranged4.skip(-5L))
        assertEquals(4L, ranged4.skip(4L))
        assertEquals(8L, ranged4.skip(8L)) // 6 virtual + 2 from slice body ("AB")
        assertEquals("CDEF", String(ranged4.use { it.readBytes() }, StandardCharsets.UTF_8))

        // 5. Non-seekable stream where delegate.skip() returns 0 falls back to buffered read-discard
        val nonSeekableDelegate = object : ByteArrayInputStream(payload) {
            override fun skip(n: Long): Long = 0L
        }
        val ranged5 = RangedInputStream(
            delegate = nonSeekableDelegate,
            startOffset = 10L,
            maxBytes = 6L,
            alreadyPositioned = false,
        )
        assertEquals(10L, ranged5.skip(10L))
        assertEquals("ABCDEF", String(ranged5.use { it.readBytes() }, StandardCharsets.UTF_8))
    }

    @Test
    fun unknownSizeFileDegradesRangeTo200OkWhileEmptyFileReturns416() {
        assertEquals(ByteRangeResult.Full, AndroidLocalLibraryHelper.parseByteRange("bytes=0-", -1L))
        assertEquals(ByteRangeResult.Unsatisfiable(0L), AndroidLocalLibraryHelper.parseByteRange("bytes=0-", 0L))

        val treeUri = "content://com.android.externalstorage.documents/tree/primary%3AMusic"
        val unknownSizeDoc = "content://com.android.externalstorage.documents/tree/primary%3AMusic/document/primary%3AMusic%2Fstream.flac"
        val emptyDoc = "content://com.android.externalstorage.documents/tree/primary%3AMusic/document/primary%3AMusic%2Fempty.flac"
        val payload = "UNKNOWN_SIZE_STREAM_BODY".toByteArray(StandardCharsets.UTF_8)

        val dataSource = FakeLocalMediaDataSource(
            authorizedTrees = setOf(treeUri),
            files = mapOf(
                unknownSizeDoc to (LocalMediaFileMeta(-1L, "audio/flac", "stream.flac") to payload),
                emptyDoc to (LocalMediaFileMeta(0L, "audio/flac", "empty.flac") to ByteArray(0)),
            ),
        )
        val proxy = AndroidLocalMediaProxy(dataSource)
        val neteaseBridge = NeteaseBridge(httpClient = FoliaHttpClients.neteaseClient())

        val unknownQuery = AndroidLocalLibraryHelper.buildLocalMediaUrl(treeUri, unknownSizeDoc, "audio").substringAfter('?')
        val unknownRes = FoliaBridgeWebViewClient.interceptLocalRequest(
            host = "localhost",
            path = FoliaBridgeWebViewClient.LOCAL_MEDIA_PROXY_PATH,
            method = "GET",
            encodedQuery = unknownQuery,
            targetUrlParam = null,
            requestHeaders = mapOf("Range" to "bytes=0-"),
            neteaseBridge = neteaseBridge,
            sourceHttpProxy = null,
            localMediaProxy = proxy,
        )
        assertNotNull(unknownRes)
        assertEquals(200, unknownRes!!.statusCode)
        assertNull(unknownRes.headers["Content-Length"])
        assertEquals("none", unknownRes.headers["Accept-Ranges"])
        assertEquals("UNKNOWN_SIZE_STREAM_BODY", String(unknownRes.stream!!.use { it.readBytes() }, StandardCharsets.UTF_8))

        val emptyQuery = AndroidLocalLibraryHelper.buildLocalMediaUrl(treeUri, emptyDoc, "audio").substringAfter('?')
        val emptyRes = FoliaBridgeWebViewClient.interceptLocalRequest(
            host = "localhost",
            path = FoliaBridgeWebViewClient.LOCAL_MEDIA_PROXY_PATH,
            method = "GET",
            encodedQuery = emptyQuery,
            targetUrlParam = null,
            requestHeaders = mapOf("Range" to "bytes=0-"),
            neteaseBridge = neteaseBridge,
            sourceHttpProxy = null,
            localMediaProxy = proxy,
        )
        assertNotNull(emptyRes)
        assertEquals(416, emptyRes!!.statusCode)
        assertEquals("bytes */0", emptyRes.headers["Content-Range"])
    }

    @Test
    fun localMediaProxyServesLyricsWithTreeContainmentAndOneMibCap() {
        val treeUri = "content://com.android.externalstorage.documents/tree/primary%3AMusic"
        val lyricDoc = "content://com.android.externalstorage.documents/tree/primary%3AMusic/document/primary%3AMusic%2F01.lrc"
        val oversizedDoc = "content://com.android.externalstorage.documents/tree/primary%3AMusic/document/primary%3AMusic%2Fhuge.lrc"
        val lyricBytes = "[00:01.00]Hello Proxy Lyric".toByteArray(StandardCharsets.UTF_8)
        val oversizedBytes = ByteArray(AndroidLocalLibraryHelper.MAX_LYRIC_FILE_BYTES.toInt() + 4096) { 'A'.code.toByte() }

        val dataSource = FakeLocalMediaDataSource(
            authorizedTrees = setOf(treeUri),
            files = mapOf(
                lyricDoc to (LocalMediaFileMeta(lyricBytes.size.toLong(), "text/plain", "01.lrc") to lyricBytes),
                oversizedDoc to (LocalMediaFileMeta(oversizedBytes.size.toLong(), "text/plain", "huge.lrc") to oversizedBytes),
            ),
        )
        val proxy = AndroidLocalMediaProxy(dataSource)
        val neteaseBridge = NeteaseBridge(httpClient = FoliaHttpClients.neteaseClient())

        val lyricQuery = AndroidLocalLibraryHelper.buildLocalMediaUrl(treeUri, lyricDoc, "lyric").substringAfter('?')
        val lyricRes = FoliaBridgeWebViewClient.interceptLocalRequest(
            host = "localhost",
            path = FoliaBridgeWebViewClient.LOCAL_MEDIA_PROXY_PATH,
            method = "GET",
            encodedQuery = lyricQuery,
            targetUrlParam = null,
            requestHeaders = emptyMap(),
            neteaseBridge = neteaseBridge,
            sourceHttpProxy = null,
            localMediaProxy = proxy,
        )
        assertNotNull(lyricRes)
        assertEquals(200, lyricRes!!.statusCode)
        assertEquals("text/plain", lyricRes.mimeType)
        assertEquals("[00:01.00]Hello Proxy Lyric", String(lyricRes.stream!!.use { it.readBytes() }, StandardCharsets.UTF_8))

        val hugeQuery = AndroidLocalLibraryHelper.buildLocalMediaUrl(treeUri, oversizedDoc, "lyric").substringAfter('?')
        val hugeRes = FoliaBridgeWebViewClient.interceptLocalRequest(
            host = "localhost",
            path = FoliaBridgeWebViewClient.LOCAL_MEDIA_PROXY_PATH,
            method = "GET",
            encodedQuery = hugeQuery,
            targetUrlParam = null,
            requestHeaders = emptyMap(),
            neteaseBridge = neteaseBridge,
            sourceHttpProxy = null,
            localMediaProxy = proxy,
        )
        assertNotNull(hugeRes)
        assertEquals(200, hugeRes!!.statusCode)
        val cappedBytes = hugeRes.stream!!.use { it.readBytes() }
        assertEquals(AndroidLocalLibraryHelper.MAX_LYRIC_FILE_BYTES.toInt(), cappedBytes.size)
        assertEquals(AndroidLocalLibraryHelper.MAX_LYRIC_FILE_BYTES.toString(), hugeRes.headers["Content-Length"])

        val unauthQuery = AndroidLocalLibraryHelper.buildLocalMediaUrl(
            "content://com.android.externalstorage.documents/tree/primary%3ASecret",
            lyricDoc,
            "lyric",
        ).substringAfter('?')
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
    }

    @Test
    fun localMediaProxyEmitsStructuredWarningsWhilePreserving403And404FallbackResponses() {
        val warnings = mutableListOf<Pair<String, String>>()

        // 1. AndroidContentResolverMediaDataSource swallows permission query failure to emptySet() -> 403 and logs warning.
        val failingContext = object : ContextWrapper(null) {
            override fun getContentResolver(): ContentResolver {
                throw SecurityException("content resolver unavailable")
            }
        }
        val contentDataSource = AndroidContentResolverMediaDataSource(failingContext).apply {
            warnLogger = { tag, message -> warnings.add(tag to message) }
        }
        val treeUri = "content://com.android.externalstorage.documents/tree/primary%3AMusic"
        val docUri = "content://com.android.externalstorage.documents/tree/primary%3AMusic/document/primary%3AMusic%2Ftrack.flac"
        val safProxy = AndroidLocalMediaProxy(contentDataSource)
        val safQuery = AndroidLocalLibraryHelper.buildLocalMediaUrl(treeUri, docUri, "audio").substringAfter('?')
        val safRes = safProxy.handleRequest("GET", safQuery, emptyMap())
        assertEquals(403, safRes.statusCode)
        assertTrue(
            warnings.any { (tag, msg) ->
                tag == "FoliaLocalMediaProxy" &&
                    msg.contains("getAuthorizedTreeUris") &&
                    msg.contains("SecurityException")
            },
        )

        // 2. Staged external audio open failure (e.g. evicted after resolveStagedEntry) returns 404 and emits sanitized warning.
        val tempCacheDir = Files.createTempDirectory("folia-media-proxy-warn-test").toFile()
        try {
            var deleteOnNextResolve: java.io.File? = null
            val stagingStore = ExternalAudioStagingStore(
                cacheDir = tempCacheDir,
                clockMs = {
                    deleteOnNextResolve?.let { target ->
                        deleteOnNextResolve = null
                        target.delete()
                    }
                    1_700_000_000_000L
                },
                metadataExtractor = { ExtractedExternalAudioMetadata(durationMs = 1_000L) },
                coverExtractor = { null },
            )
            val staged = stagingStore.stageStream(
                sourceUri = "content://com.android.providers.media.documents/document/audio%3A999",
                displayName = "secret_track.flac",
                mimeType = "audio/flac",
                openInputStream = { ByteArrayInputStream("AUDIO_BYTES".toByteArray(StandardCharsets.UTF_8)) },
            ) as ExternalAudioStageResult.Success

            val externalProxy = AndroidLocalMediaProxy(
                dataSource = FakeLocalMediaDataSource(emptySet(), emptyMap()),
                externalAudioStagingStore = stagingStore,
            ).apply {
                warnLogger = { tag, message -> warnings.add(tag to message) }
            }

            deleteOnNextResolve = staged.file
            val query = "treeUri=${URLEncoder.encode(AndroidLocalLibraryHelper.EXTERNAL_AUDIO_TREE_URI, "UTF-8")}" +
                "&documentUri=${URLEncoder.encode(staged.entry.stagedUri, "UTF-8")}&kind=audio"
            val res = externalProxy.handleRequest("GET", query, emptyMap())
            assertEquals(404, res.statusCode)
            val openWarnings = warnings.filter { (_, msg) -> msg.contains("openResolvedStream") }
            assertTrue("Expected openResolvedStream warning", openWarnings.isNotEmpty())
            assertTrue(openWarnings.all { (tag, _) -> tag == "FoliaLocalMediaProxy" })
            assertTrue(
                openWarnings.any { (_, msg) ->
                    msg.contains("kind=audio") &&
                        msg.contains("startOffset=0") &&
                        msg.contains("FileNotFoundException")
                },
            )
            assertTrue(openWarnings.none { (_, msg) -> msg.contains(tempCacheDir.name) || msg.contains("secret_track") })
        } finally {
            tempCacheDir.deleteRecursively()
        }
    }

    @Test
    fun externalAudioSourceUriAcceptsUnencodedSpacesBracketsCjkPlusAndRejectsMaliciousInputs() {
        val validUris = listOf(
            "content://com.example.filemanager/external/[FLAC] 周杰伦 - 晴天 (Live).flac",
            "content://com.tencent.mm.external.fileprovider/attachment/01 + Bonus [24bit] Song.mp3",
            "content://com.android.providers.downloads.documents/document/raw:%2Fstorage%2FMy Music%2F[Hi-Res] 曲目.flac",
            "content://com.example.files/music/A+B C [Live].m4a?version=1 2",
        )
        for (uri in validUris) {
            assertTrue("Expected valid external audio URI: $uri", AndroidLocalLibraryHelper.isValidExternalAudioSourceUri(uri))
            assertTrue("Expected valid external audio URI wrapper: $uri", AndroidLocalLibraryHelper.isValidExternalAudioUri(uri))
        }

        val rejectedUris = listOf(
            null,
            "",
            "   ",
            "file:///sdcard/Music/[FLAC] Song.flac",
            "content:///missing-authority/song.mp3",
            "content://com.example.files",
            "content://com.example.files/   \t",
            "content://bad authority/song.mp3",
            "content://com.example.files/music/song\u0000.mp3",
            "content://com.example.files/music/song%00.mp3",
            "content://com.example.files/music/song\r\n.mp3",
            "content://com.example.files/music/song%0d%0a.mp3",
            "content://com.example.files/music/../secret.mp3",
            "content://com.example.files/music/%2e%2e/secret.mp3",
            "content://com.example.files/music/%2E%2E%5Csecret.mp3",
        )
        for (uri in rejectedUris) {
            assertFalse("Expected rejected external audio URI: $uri", AndroidLocalLibraryHelper.isValidExternalAudioSourceUri(uri))
        }
    }

    @Test
    fun safContainmentAndMediaProxyServeThirdPartyUrisWithUnencodedSpacesBracketsAndPlus() {
        val treeId = "share:My Music [FLAC] + Hi-Res"
        val treeUri = "content://com.example.smb.documents/tree/$treeId"
        val docPrefix = "$treeUri/document/$treeId%2F"
        val audioDocUri = "$docPrefix[FLAC] 周杰伦 - 晴天 + Live.flac"
        val lyricDocUri = "$docPrefix[FLAC] 周杰伦 - 晴天 + Live.lrc"
        val authorized = setOf(treeUri)

        assertTrue(AndroidLocalLibraryHelper.isDocumentUriWithinTree(treeUri, audioDocUri, authorized))
        assertTrue(AndroidLocalLibraryHelper.isDocumentUriWithinTree(treeUri, lyricDocUri, authorized))

        // Encoded and raw traversal or NUL in third-party SAF URIs must still be rejected.
        val traversalDoc = "$docPrefix%2e%2e%2Fsecret.flac"
        val nulDoc = "${docPrefix}song%00.flac"
        assertFalse(AndroidLocalLibraryHelper.isDocumentUriWithinTree(treeUri, traversalDoc, authorized))
        assertFalse(AndroidLocalLibraryHelper.isDocumentUriWithinTree(treeUri, nulDoc, authorized))

        val audioBytes = "FLAC-AUDIO-PAYLOAD-BYTES".toByteArray(StandardCharsets.UTF_8)
        val lyricBytes = "[00:01.00]晴天".toByteArray(StandardCharsets.UTF_8)
        val coverBytes = byteArrayOf(0x89.toByte(), 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x01)
        val dataSource = FakeLocalMediaDataSource(
            authorizedTrees = authorized,
            files = mapOf(
                audioDocUri to (LocalMediaFileMeta(audioBytes.size.toLong(), "audio/flac", "[FLAC] 周杰伦 - 晴天 + Live.flac") to audioBytes),
                lyricDocUri to (LocalMediaFileMeta(lyricBytes.size.toLong(), "text/plain", "[FLAC] 周杰伦 - 晴天 + Live.lrc") to lyricBytes),
            ),
            embeddedCovers = mapOf(audioDocUri to coverBytes),
        )
        val proxy = AndroidLocalMediaProxy(dataSource)

        val audioUrl = AndroidLocalLibraryHelper.buildLocalMediaUrl(treeUri, audioDocUri, "audio")
        val lyricUrl = AndroidLocalLibraryHelper.buildLocalMediaUrl(treeUri, lyricDocUri, "lyric")
        val coverUrl = AndroidLocalLibraryHelper.buildLocalMediaUrl(treeUri, audioDocUri, "embeddedCover")

        // Verify RFC 3986 %20 encoding (no '+' for spaces) and exact round-trip with FoliaBridgeWebViewClient.
        val audioQuery = audioUrl.substringAfter('?')
        assertFalse("Expected spaces to be encoded as %20 instead of +", audioQuery.contains('+'))
        assertEquals(
            treeUri,
            FoliaBridgeWebViewClient.extractEncodedQueryParam(audioQuery, AndroidLocalLibraryHelper.QUERY_PARAM_TREE_URI),
        )
        assertEquals(
            audioDocUri,
            FoliaBridgeWebViewClient.extractEncodedQueryParam(audioQuery, AndroidLocalLibraryHelper.QUERY_PARAM_DOCUMENT_URI),
        )
        assertEquals(
            "audio",
            FoliaBridgeWebViewClient.extractEncodedQueryParam(audioQuery, AndroidLocalLibraryHelper.QUERY_PARAM_KIND),
        )

        val audioRes = proxy.handleRequest("GET", audioQuery, emptyMap())
        assertEquals(200, audioRes.statusCode)
        assertArrayEquals(audioBytes, audioRes.stream?.readBytes() ?: audioRes.body)

        val rangeRes = proxy.handleRequest("GET", audioQuery, mapOf("Range" to "bytes=0-3"))
        assertEquals(206, rangeRes.statusCode)
        assertArrayEquals("FLAC".toByteArray(StandardCharsets.UTF_8), rangeRes.stream?.readBytes() ?: rangeRes.body)

        val lyricRes = proxy.handleRequest("GET", lyricUrl.substringAfter('?'), emptyMap())
        assertEquals(200, lyricRes.statusCode)
        assertArrayEquals(lyricBytes, lyricRes.stream?.readBytes() ?: lyricRes.body)

        val coverRes = proxy.handleRequest("GET", coverUrl.substringAfter('?'), emptyMap())
        assertEquals(200, coverRes.statusCode)
        assertArrayEquals(coverBytes, coverRes.stream?.readBytes() ?: coverRes.body)

        // Malicious traversal query still returns 403.
        val traversalQuery = AndroidLocalLibraryHelper.buildLocalMediaUrl(treeUri, traversalDoc, "audio").substringAfter('?')
        assertEquals(403, proxy.handleRequest("GET", traversalQuery, emptyMap()).statusCode)
    }
}
