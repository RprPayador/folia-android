package top.izuna.foliamajor.android

import android.media.MediaMetadataRetriever
import android.net.TestUri
import android.net.Uri
import android.provider.DocumentsContract
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import top.izuna.foliamajor.android.local.AndroidLocalLibraryHelper
import top.izuna.foliamajor.android.local.AndroidSafLocalLibrary
import top.izuna.foliamajor.android.local.SafAudioMetadataSession
import top.izuna.foliamajor.android.local.SafDocumentBackend
import top.izuna.foliamajor.android.local.SafPersistedPermission
import top.izuna.foliamajor.android.local.SafRawChildDocument
import java.io.ByteArrayInputStream
import java.io.IOException
import java.io.InputStream
import java.net.URLEncoder
import java.nio.charset.StandardCharsets
import java.util.Collections
import java.util.concurrent.CancellationException
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger

class AndroidSafLocalLibraryTest {

    private class FakeMetadataSession(
        private val tags: Map<Int, String?> = emptyMap(),
        private val picture: ByteArray? = null,
        private val pictureError: Throwable? = null,
        private val closeError: Throwable? = null,
        private val onExtractEmbeddedPicture: () -> Unit = {},
        private val onClose: () -> Unit = {},
    ) : SafAudioMetadataSession {
        override fun extractMetadata(keyCode: Int): String? = tags[keyCode]

        override fun extractEmbeddedPicture(): ByteArray? {
            onExtractEmbeddedPicture()
            pictureError?.let { throw it }
            return picture
        }

        override fun close() {
            onClose()
            closeError?.let { throw it }
        }
    }

    private class FakeSafDocumentBackend : SafDocumentBackend {
        val persistedPermissions = mutableListOf<SafPersistedPermission>()
        var takePermissionError: Throwable? = null
        var releasePermissionError: Throwable? = null
        var listPermissionsError: Throwable? = null

        val rootDisplayNames = mutableMapOf<String, String?>()
        val rootDisplayNameErrors = mutableMapOf<String, Throwable>()
        val readableRoots = mutableSetOf<String>()
        val childrenByParentId = mutableMapOf<String, List<SafRawChildDocument>?>()
        val childListErrors = mutableMapOf<String, Throwable>()
        val fileBytesByUri = mutableMapOf<String, ByteArray>()
        val openStreamErrors = mutableMapOf<String, Throwable>()
        val buildUriErrors = mutableMapOf<String, Throwable>()
        val metadataSessionsByUri = mutableMapOf<String, () -> SafAudioMetadataSession>()

        val takenUris = mutableListOf<String>()
        val releasedUris = mutableListOf<String>()
        val metadataOpenCalls: MutableList<String> = Collections.synchronizedList(mutableListOf())

        override fun parseUri(uriString: String): Uri {
            val trimmed = uriString.trim()
            if (trimmed.isEmpty() || !trimmed.contains("://")) {
                throw IllegalArgumentException("Malformed URI: $uriString")
            }
            return TestUri(trimmed)
        }

        override fun takePersistableReadPermission(treeUri: Uri) {
            takePermissionError?.let { throw it }
            takenUris.add(treeUri.toString())
            if (persistedPermissions.none { it.uri.toString() == treeUri.toString() && it.isReadPermission }) {
                persistedPermissions.add(SafPersistedPermission(treeUri, isReadPermission = true))
            }
        }

        override fun releasePersistableReadPermission(treeUri: Uri) {
            releasePermissionError?.let { throw it }
            releasedUris.add(treeUri.toString())
            persistedPermissions.removeAll { it.uri.toString() == treeUri.toString() }
        }

        override fun getPersistedUriPermissions(): List<SafPersistedPermission> {
            listPermissionsError?.let { throw it }
            return persistedPermissions.toList()
        }

        override fun getTreeDocumentId(treeUri: Uri): String {
            val parsed = AndroidLocalLibraryHelper.parseSafTreeUri(treeUri.toString())
                ?: throw IllegalArgumentException("Invalid SAF tree URI: $treeUri")
            return parsed.treeDocumentId
        }

        override fun buildDocumentUriUsingTree(treeUri: Uri, documentId: String): Uri {
            buildUriErrors[documentId]?.let { throw it }
            val encodedDocId = URLEncoder.encode(documentId, "UTF-8").replace("+", "%20")
            return TestUri("${treeUri}/document/$encodedDocId")
        }

        override fun queryRootDisplayName(treeUri: Uri, treeDocId: String): String? {
            rootDisplayNameErrors[treeDocId]?.let { throw it }
            return rootDisplayNames[treeDocId]
        }

        override fun isTreeRootReadable(treeUri: Uri, treeDocId: String): Boolean {
            return treeDocId in readableRoots
        }

        override fun listChildDocuments(
            treeUri: Uri,
            parentDocId: String,
            checkCancelled: () -> Unit,
        ): List<SafRawChildDocument>? {
            checkCancelled()
            childListErrors[parentDocId]?.let { throw it }
            return childrenByParentId[parentDocId]
        }

        override fun openInputStream(documentUri: Uri): InputStream? {
            openStreamErrors[documentUri.toString()]?.let { throw it }
            val bytes = fileBytesByUri[documentUri.toString()] ?: return null
            return ByteArrayInputStream(bytes)
        }

        override fun openAudioMetadataSession(documentUri: Uri): SafAudioMetadataSession {
            metadataOpenCalls.add(documentUri.toString())
            val factory = metadataSessionsByUri[documentUri.toString()]
                ?: return FakeMetadataSession()
            return factory()
        }
    }

    private val treeUriString = "content://com.android.externalstorage.documents/tree/primary%3AMusic"
    private val treeUri = TestUri(treeUriString)
    private val dirMime = DocumentsContract.Document.MIME_TYPE_DIR

    @Test
    fun persistAndReleaseTreePermissionHandleSuccessAndFailures() {
        val backend = FakeSafDocumentBackend()
        val library = AndroidSafLocalLibrary(backend)

        assertTrue(library.persistTreePermission(treeUri))
        assertEquals(listOf(treeUriString), backend.takenUris)

        backend.takePermissionError = SecurityException("no grant")
        assertFalse(library.persistTreePermission(treeUri))

        assertTrue(library.releaseTreePermission(treeUriString))
        assertEquals(listOf(treeUriString), backend.releasedUris)

        // Malformed URI should fail cleanly without throwing
        assertFalse(library.releaseTreePermission("not-a-valid-uri"))

        backend.releasePermissionError = SecurityException("revoke failed")
        assertFalse(library.releaseTreePermission(treeUriString))
    }

    @Test
    fun resolveTreeDisplayNameUsesQueriedNameAndFallsBackCleanly() {
        val backend = FakeSafDocumentBackend()
        val library = AndroidSafLocalLibrary(backend)

        backend.rootDisplayNames["primary:Music"] = "  Lossless Library  "
        assertEquals("Lossless Library", library.resolveTreeDisplayName(treeUri))

        // Blank queried name falls back to treeDocId segment
        backend.rootDisplayNames["primary:Music"] = "   "
        assertEquals("Music", library.resolveTreeDisplayName(treeUri))

        // Query exception falls back to treeDocId segment
        backend.rootDisplayNameErrors["primary:Music"] = RuntimeException("provider died")
        assertEquals("Music", library.resolveTreeDisplayName(treeUri))

        // Non-tree URI falls back to default "Music"
        assertEquals("Music", library.resolveTreeDisplayName(TestUri("content://invalid/path")))
    }

    @Test
    fun listAuthorizedDirectoriesFiltersNonReadPermissionsAndHandlesErrors() {
        val backend = FakeSafDocumentBackend()
        val secondTree = TestUri("content://com.android.externalstorage.documents/tree/primary%3AAlbums")
        val writeOnlyTree = TestUri("content://com.android.externalstorage.documents/tree/primary%3ADownloads")

        backend.persistedPermissions.addAll(
            listOf(
                SafPersistedPermission(treeUri, isReadPermission = true),
                SafPersistedPermission(writeOnlyTree, isReadPermission = false),
                SafPersistedPermission(secondTree, isReadPermission = true),
            ),
        )
        backend.readableRoots.add("primary:Music")
        backend.rootDisplayNames["primary:Music"] = "My Music"
        backend.rootDisplayNames["primary:Albums"] = "Albums"

        val library = AndroidSafLocalLibrary(backend)
        val dirs = library.listAuthorizedDirectories()

        assertEquals(2, dirs.size)
        assertEquals("My Music", dirs[0].displayName)
        assertTrue(dirs[0].readable)
        assertEquals("Albums", dirs[1].displayName)
        assertFalse(dirs[1].readable)

        backend.listPermissionsError = SecurityException("resolver unavailable")
        assertEquals(emptyList<Any>(), library.listAuthorizedDirectories())
    }

    @Test
    fun checkTreePermissionHandlesMalformedUnpersistedReadableAndUnreadableStates() {
        val backend = FakeSafDocumentBackend()
        val library = AndroidSafLocalLibrary(backend)

        // Malformed URI
        val malformed = library.checkTreePermission("bad-uri")
        assertEquals("bad-uri", malformed.treeUri)
        assertEquals("", malformed.displayName)
        assertFalse(malformed.readable)

        // Not persisted yet
        backend.rootDisplayNames["primary:Music"] = "Music"
        val unpersisted = library.checkTreePermission(treeUriString)
        assertEquals("Music", unpersisted.displayName)
        assertFalse(unpersisted.readable)

        // Persisted but root not readable
        backend.persistedPermissions.add(SafPersistedPermission(treeUri, isReadPermission = true))
        val unreadable = library.checkTreePermission(treeUriString)
        assertFalse(unreadable.readable)

        // Persisted and readable
        backend.readableRoots.add("primary:Music")
        val readable = library.checkTreePermission(treeUriString)
        assertTrue(readable.readable)
        assertEquals("Music", readable.displayName)

        // Exception querying persisted permissions
        backend.listPermissionsError = RuntimeException("boom")
        assertFalse(library.checkTreePermission(treeUriString).readable)
    }

    @Test
    fun scanTreeTraversesRecursivelyFiltersFilesAndExtractsMetadata() {
        val backend = FakeSafDocumentBackend()
        backend.rootDisplayNames["primary:Music"] = "Music"
        backend.childrenByParentId["primary:Music"] = listOf(
            SafRawChildDocument("doc_dot", ".", null, 0L, 0L),
            SafRawChildDocument("doc_dotdot", "..", null, 0L, 0L),
            SafRawChildDocument("doc_blank", "   ", null, 0L, 0L),
            SafRawChildDocument("doc_readme", "readme.txt", "text/plain", 128L, 100L),
            SafRawChildDocument("doc_dir_b", "AlbumB", dirMime, 0L, 0L),
            SafRawChildDocument("doc_dir_a", "AlbumA", dirMime, 0L, 0L),
            SafRawChildDocument("doc_root_cover", "Cover.PNG", "application/octet-stream", -5L, -10L),
        )
        backend.childrenByParentId["doc_dir_a"] = listOf(
            SafRawChildDocument("doc_a_track", "01.flac", "application/octet-stream", 2048L, 1700L),
            SafRawChildDocument("doc_a_lrc", "01.lrc", "text/plain", 64L, 1701L),
            SafRawChildDocument("doc_a_tlrc", "01.t.lrc", "text/plain", 48L, 1702L),
        )
        backend.childrenByParentId["doc_dir_b"] = listOf(
            SafRawChildDocument("doc_b_track", "02.mp3", "audio/mpeg", 1024L, 1800L),
        )

        val closedCount = AtomicInteger(0)
        val embeddedPictureCalls = AtomicInteger(0)
        val trackAUri = backend.buildDocumentUriUsingTree(treeUri, "doc_a_track").toString()
        val trackBUri = backend.buildDocumentUriUsingTree(treeUri, "doc_b_track").toString()

        backend.metadataSessionsByUri[trackAUri] = {
            FakeMetadataSession(
                tags = mapOf(
                    MediaMetadataRetriever.METADATA_KEY_DURATION to "215000",
                    MediaMetadataRetriever.METADATA_KEY_BITRATE to "920000",
                    MediaMetadataRetriever.METADATA_KEY_TITLE to "  Night Drive  ",
                    MediaMetadataRetriever.METADATA_KEY_ARTIST to "Synth Artist",
                    MediaMetadataRetriever.METADATA_KEY_ALBUMARTIST to "Various",
                    MediaMetadataRetriever.METADATA_KEY_ALBUM to "Midnight",
                    MediaMetadataRetriever.METADATA_KEY_CD_TRACK_NUMBER to "1/10",
                    MediaMetadataRetriever.METADATA_KEY_DISC_NUMBER to "2/2",
                ),
                picture = byteArrayOf(1, 2, 3),
                onExtractEmbeddedPicture = { embeddedPictureCalls.incrementAndGet() },
                onClose = { closedCount.incrementAndGet() },
            )
        }
        backend.metadataSessionsByUri[trackBUri] = {
            FakeMetadataSession(
                tags = mapOf(
                    MediaMetadataRetriever.METADATA_KEY_DURATION to "-500",
                    MediaMetadataRetriever.METADATA_KEY_BITRATE to "bad",
                    MediaMetadataRetriever.METADATA_KEY_TITLE to "   ",
                    MediaMetadataRetriever.METADATA_KEY_CD_TRACK_NUMBER to "0",
                ),
                pictureError = IllegalStateException("corrupt art"),
                closeError = RuntimeException("ignore close failure"),
                onExtractEmbeddedPicture = { embeddedPictureCalls.incrementAndGet() },
                onClose = { closedCount.incrementAndGet() },
            )
        }

        val library = AndroidSafLocalLibrary(backend)
        val result = library.scanTree(treeUriString)

        assertEquals(treeUriString, result.treeUri)
        assertEquals("Music", result.rootFolderName)
        assertEquals(5, result.relevantFileCount)
        assertEquals(result.audioTracks.size + result.lyrics.size + result.covers.size, result.relevantFileCount)
        assertEquals(0, result.ignoreRuleCount)
        assertTrue(result.unreadablePaths.isEmpty())

        // Lowercase alphabetical sorting: AlbumA before AlbumB, Cover.PNG after AlbumB
        assertEquals(listOf("Music/AlbumA/01.flac", "Music/AlbumB/02.mp3"), result.audioTracks.map { it.relativePath })
        assertEquals(2, result.lyrics.size)
        assertEquals(listOf("lyric", "translationLyric"), result.lyrics.map { it.kind })
        assertEquals(1, result.covers.size)
        assertEquals(0L, result.covers[0].size)
        assertEquals(0L, result.covers[0].lastModified)
        assertEquals("image/png", result.covers[0].mimeType)

        val trackA = result.audioTracks[0]
        assertFalse(trackA.reused)
        assertEquals("audio/flac", trackA.mimeType)
        assertEquals(215000L, trackA.durationMs)
        assertEquals(920000, trackA.bitrate)
        assertEquals("Night Drive", trackA.title)
        assertEquals("Synth Artist", trackA.artist)
        assertEquals("Various", trackA.albumArtist)
        assertEquals("Midnight", trackA.album)
        assertEquals(1, trackA.trackNumber)
        assertEquals(2, trackA.discNumber)
        assertNull(trackA.hasEmbeddedCover)

        val trackB = result.audioTracks[1]
        assertEquals(0L, trackB.durationMs)
        assertEquals(0, trackB.bitrate)
        assertNull(trackB.title)
        assertNull(trackB.trackNumber)
        assertNull(trackB.hasEmbeddedCover)
        assertEquals(0, embeddedPictureCalls.get())
        assertEquals(2, closedCount.get())
    }

    @Test
    fun scanTreeAppliesFoliaIgnoreWithBomDecodingNestedRulesAndIgnoredFolderPaths() {
        val backend = FakeSafDocumentBackend()
        backend.rootDisplayNames["primary:Music"] = "Music"
        backend.childrenByParentId["primary:Music"] = listOf(
            SafRawChildDocument("doc_ignore_root", ".foliaignore", "text/plain", 32L, 100L),
            SafRawChildDocument("doc_skip_wav", "temp.wav", "audio/wav", 500L, 100L),
            SafRawChildDocument("doc_keep_wav", "keep.wav", "audio/wav", 500L, 100L),
            SafRawChildDocument("doc_ignored_dir", "Podcasts", dirMime, 0L, 0L),
            SafRawChildDocument("doc_nested", "Nested", dirMime, 0L, 0L),
        )
        backend.childrenByParentId["doc_ignored_dir"] = listOf(
            SafRawChildDocument("doc_pod", "ep1.mp3", "audio/mpeg", 900L, 100L),
        )
        backend.childrenByParentId["doc_nested"] = listOf(
            SafRawChildDocument("doc_ignore_nested", ".foliaignore", "text/plain", 32L, 100L),
            SafRawChildDocument("doc_draft", "draft.mp3", "audio/mpeg", 400L, 100L),
            SafRawChildDocument("doc_final", "final.flac", "audio/flac", 800L, 100L),
        )

        // Root .foliaignore encoded with UTF-8 BOM
        val rootIgnoreUri = backend.buildDocumentUriUsingTree(treeUri, "doc_ignore_root").toString()
        val utf8Bom = byteArrayOf(0xEF.toByte(), 0xBB.toByte(), 0xBF.toByte())
        backend.fileBytesByUri[rootIgnoreUri] = utf8Bom + "*.wav\n!keep.wav\n".toByteArray(StandardCharsets.UTF_8)

        // Nested .foliaignore encoded with UTF-16LE BOM
        val nestedIgnoreUri = backend.buildDocumentUriUsingTree(treeUri, "doc_ignore_nested").toString()
        val utf16LeBom = byteArrayOf(0xFF.toByte(), 0xFE.toByte())
        backend.fileBytesByUri[nestedIgnoreUri] = utf16LeBom + "draft.mp3\n".toByteArray(StandardCharsets.UTF_16LE)

        val library = AndroidSafLocalLibrary(backend)
        val result = library.scanTree(
            treeUriString = treeUriString,
            rootFolderNameOverride = "CustomRoot",
            ignoredFolderPaths = setOf("CustomRoot/Podcasts"),
        )

        assertEquals("CustomRoot", result.rootFolderName)
        assertEquals(3, result.ignoreRuleCount)
        assertEquals(
            listOf("CustomRoot/keep.wav", "CustomRoot/Nested/final.flac"),
            result.audioTracks.map { it.relativePath },
        )
    }

    @Test
    fun scanTreeSupportsUtf16BeIgnoreFileAndRecoversFromMetadataOpenFailure() {
        val backend = FakeSafDocumentBackend()
        backend.rootDisplayNames["primary:Music"] = "Music"
        backend.childrenByParentId["primary:Music"] = listOf(
            SafRawChildDocument("doc_ignore", ".foliaignore", "text/plain", 32L, 100L),
            SafRawChildDocument("doc_skip", "skip.mp3", "audio/mpeg", 100L, 10L),
            SafRawChildDocument("doc_broken", "broken.flac", "audio/flac", 200L, 20L),
        )

        val ignoreUri = backend.buildDocumentUriUsingTree(treeUri, "doc_ignore").toString()
        val utf16BeBom = byteArrayOf(0xFE.toByte(), 0xFF.toByte())
        backend.fileBytesByUri[ignoreUri] = utf16BeBom + "skip.mp3\n".toByteArray(StandardCharsets.UTF_16BE)

        val brokenUri = backend.buildDocumentUriUsingTree(treeUri, "doc_broken").toString()
        backend.metadataSessionsByUri[brokenUri] = {
            throw RuntimeException("setDataSource failed")
        }

        val library = AndroidSafLocalLibrary(backend)
        val result = library.scanTree(treeUriString)

        assertEquals(1, result.ignoreRuleCount)
        assertEquals(1, result.audioTracks.size)
        val track = result.audioTracks[0]
        assertEquals("Music/broken.flac", track.relativePath)
        assertFalse(track.reused)
        assertEquals(0L, track.durationMs)
        assertNull(track.title)
        assertNull(track.hasEmbeddedCover)
    }

    @Test
    fun scanTreeReusesKnownSignaturesAndThrottlesProgressCallbacks() {
        val backend = FakeSafDocumentBackend()
        backend.rootDisplayNames["primary:Music"] = "Music"
        backend.childrenByParentId["primary:Music"] = (1..7).map { idx ->
            SafRawChildDocument("doc_$idx", "0$idx.mp3", "audio/mpeg", 1000L + idx, 5000L)
        }

        val knownSignatures = mapOf(
            "Music/01.mp3" to "Music/01.mp3::1001::5000",
            // Mismatched signature should trigger re-extraction
            "Music/02.mp3" to "Music/02.mp3::999::5000",
        )
        val progressEvents = mutableListOf<Triple<Int, Int, String>>()

        val library = AndroidSafLocalLibrary(backend)
        val result = library.scanTree(
            treeUriString = treeUriString,
            knownSignatures = knownSignatures,
            onProgress = { completed, total, folder ->
                progressEvents.add(Triple(completed, total, folder))
            },
        )

        assertEquals(7, result.audioTracks.size)
        assertTrue(result.audioTracks[0].reused)
        assertFalse(result.audioTracks[1].reused)
        // Metadata extraction skipped for track 01, called for tracks 02..07
        assertEquals(6, backend.metadataOpenCalls.size)
        // Progress emitted at start (0/7), 5th track (5/7), and end (7/7)
        assertEquals(
            listOf(
                Triple(0, 7, "Music"),
                Triple(5, 7, "Music"),
                Triple(7, 7, "Music"),
            ),
            progressEvents,
        )
    }

    @Test
    fun scanTreeHandlesEmptyDirectoryAndSubtreeErrorRecoveryWhileRootFailureThrows() {
        val backend = FakeSafDocumentBackend()
        backend.rootDisplayNames["primary:Music"] = "Music"
        backend.childrenByParentId["primary:Music"] = emptyList()

        val library = AndroidSafLocalLibrary(backend)
        val emptyResult = library.scanTree(treeUriString)
        assertEquals(0, emptyResult.relevantFileCount)
        assertTrue(emptyResult.audioTracks.isEmpty())
        assertTrue(emptyResult.unreadablePaths.isEmpty())

        // Subtree failures (exception + null cursor) are recorded in unreadablePaths while healthy siblings succeed
        backend.childrenByParentId["primary:Music"] = listOf(
            SafRawChildDocument("dir_bad_throw", "BrokenThrow", dirMime, 0L, 0L),
            SafRawChildDocument("dir_bad_null", "BrokenNull", dirMime, 0L, 0L),
            SafRawChildDocument("dir_ok", "Healthy", dirMime, 0L, 0L),
        )
        backend.childListErrors["dir_bad_throw"] = IOException("storage detached")
        backend.childrenByParentId["dir_bad_null"] = null
        backend.childrenByParentId["dir_ok"] = listOf(
            SafRawChildDocument("doc_ok", "good.flac", "audio/flac", 512L, 99L),
        )

        val partialResult = library.scanTree(treeUriString)
        assertEquals(listOf("Music/BrokenNull", "Music/BrokenThrow"), partialResult.unreadablePaths)
        assertEquals(listOf("Music/Healthy/good.flac"), partialResult.audioTracks.map { it.relativePath })

        // Root failure must propagate
        backend.childrenByParentId["primary:Music"] = null
        try {
            library.scanTree(treeUriString)
            fail("Expected IllegalStateException when root cursor is null")
        } catch (err: IllegalStateException) {
            assertTrue(err.message.orEmpty().contains("null cursor"))
        }

        // Malformed URI must propagate
        try {
            library.scanTree("invalid-uri")
            fail("Expected IllegalArgumentException for malformed URI")
        } catch (_: IllegalArgumentException) {
            // Expected
        }
    }

    @Test
    fun scanTreeRespectsCancellationDuringTraversalAndMetadataExtraction() {
        val backend = FakeSafDocumentBackend()
        backend.rootDisplayNames["primary:Music"] = "Music"
        backend.childrenByParentId["primary:Music"] = listOf(
            SafRawChildDocument("doc_1", "01.mp3", "audio/mpeg", 100L, 1L),
            SafRawChildDocument("doc_2", "02.mp3", "audio/mpeg", 100L, 1L),
        )

        val library = AndroidSafLocalLibrary(backend)

        // Immediate cancellation before scan starts
        try {
            library.scanTree(treeUriString, isCancelled = { true })
            fail("Expected CancellationException")
        } catch (_: CancellationException) {
            // Expected
        }

        // Cancel during metadata extraction after first track (sequential mode for deterministic count)
        val sequentialLibrary = AndroidSafLocalLibrary(backend, metadataConcurrency = 1)
        val cancelled = AtomicBoolean(false)
        val firstTrackUri = backend.buildDocumentUriUsingTree(treeUri, "doc_1").toString()
        backend.metadataSessionsByUri[firstTrackUri] = {
            cancelled.set(true)
            FakeMetadataSession()
        }

        try {
            sequentialLibrary.scanTree(treeUriString, isCancelled = { cancelled.get() })
            fail("Expected CancellationException during metadata extraction")
        } catch (_: CancellationException) {
            // Expected
        }
        assertEquals(1, backend.metadataOpenCalls.size)
    }

    @Test
    fun emitsStructuredSanitizedWarningsWhilePreservingFallbackReturnValues() {
        val backend = FakeSafDocumentBackend()
        val warnings = mutableListOf<Pair<String, String>>()
        val library = AndroidSafLocalLibrary(backend) { tag, message ->
            warnings.add(tag to message)
        }

        // 1. Permission query failure returns emptyList() / readable=false and logs warning.
        backend.listPermissionsError = SecurityException("resolver denied")
        assertEquals(emptyList<Any>(), library.listAuthorizedDirectories())
        assertFalse(library.checkTreePermission(treeUriString).readable)
        backend.listPermissionsError = null

        // 2. .foliaignore read failure, metadata extraction failure, and subtree traversal failure.
        backend.rootDisplayNames["primary:Music"] = "Music"
        backend.childrenByParentId["primary:Music"] = listOf(
            SafRawChildDocument("doc_ignore", ".foliaignore", "text/plain", 32L, 100L),
            SafRawChildDocument("doc_broken_audio", "broken.flac", "audio/flac", 200L, 20L),
            SafRawChildDocument("doc_broken_dir", "UnreadableAlbum", dirMime, 0L, 0L),
        )
        val ignoreUri = backend.buildDocumentUriUsingTree(treeUri, "doc_ignore").toString()
        backend.openStreamErrors[ignoreUri] = IOException("ignore read failed")
        val brokenAudioUri = backend.buildDocumentUriUsingTree(treeUri, "doc_broken_audio").toString()
        backend.metadataSessionsByUri[brokenAudioUri] = {
            throw IllegalStateException("metadata decoder crashed")
        }
        backend.childListErrors["doc_broken_dir"] = IOException("subtree detached")

        val result = library.scanTree(treeUriString)
        assertEquals(0, result.ignoreRuleCount)
        assertEquals(listOf("Music/UnreadableAlbum"), result.unreadablePaths)
        assertEquals(1, result.audioTracks.size)
        assertNull(result.audioTracks[0].title)
        assertEquals(0L, result.audioTracks[0].durationMs)

        assertTrue(warnings.isNotEmpty())
        assertTrue(warnings.all { (tag, _) -> tag == "FoliaSafLocalLibrary" })
        val messages = warnings.map { it.second }
        assertTrue(messages.any { it.contains("listAuthorizedDirectories") && it.contains("SecurityException") })
        assertTrue(messages.any { it.contains("checkTreePermission getPersistedUriPermissions") && it.contains("SecurityException") })
        assertTrue(messages.any { it.contains("readTextFile") && it.contains("IOException") })
        assertTrue(messages.any { it.contains("extractAudioMetadata") && it.contains("IllegalStateException") })
        assertTrue(messages.any { it.contains("scanTree subtree") && it.contains("IOException") })
        // Logs must not leak raw document URIs or local folder paths.
        assertTrue(messages.none { it.contains("primary%3A") || it.contains("UnreadableAlbum") || it.contains("broken.flac") })
    }

    @Test
    fun scanTreeHandlesBracketedFoliaIgnoreRulesAndRecoversFromIgnoreLoadErrors() {
        val backend = FakeSafDocumentBackend()
        val warnings = mutableListOf<Pair<String, String>>()
        backend.rootDisplayNames["primary:Music"] = "Music"
        backend.childrenByParentId["primary:Music"] = listOf(
            SafRawChildDocument("doc_ignore_root", ".foliaignore", "text/plain", 64L, 100L),
            SafRawChildDocument("dir_live", "[2024-01] Live", dirMime, 0L, 0L),
            SafRawChildDocument("dir_flac", "[FLAC - 24bit]", dirMime, 0L, 0L),
            SafRawChildDocument("dir_cd", "[CD2-1]", dirMime, 0L, 0L),
            SafRawChildDocument("dir_nested_broken", "NestedBrokenIgnore", dirMime, 0L, 0L),
            SafRawChildDocument("doc_keep_root", "01.flac", "audio/flac", 512L, 100L),
        )
        backend.childrenByParentId["dir_live"] = listOf(
            SafRawChildDocument("doc_live_track", "live.mp3", "audio/mpeg", 200L, 100L),
        )
        backend.childrenByParentId["dir_flac"] = listOf(
            SafRawChildDocument("doc_flac_track", "hi_res.flac", "audio/flac", 400L, 100L),
        )
        backend.childrenByParentId["dir_cd"] = listOf(
            SafRawChildDocument("doc_cd_track", "disc2.flac", "audio/flac", 300L, 100L),
        )
        backend.childrenByParentId["dir_nested_broken"] = listOf(
            SafRawChildDocument("doc_ignore_nested_broken", ".foliaignore", "text/plain", 16L, 100L),
            SafRawChildDocument("doc_nested_ignored_by_root", "skip.wav", "audio/wav", 128L, 100L),
            SafRawChildDocument("doc_nested_keep", "02.mp3", "audio/mpeg", 256L, 100L),
        )

        val rootIgnoreUri = backend.buildDocumentUriUsingTree(treeUri, "doc_ignore_root").toString()
        backend.fileBytesByUri[rootIgnoreUri] = """
            [2024-01] Live/
            [FLAC - 24bit]/
            [CD2-1]/
            [!]
            [unclosed
            *.wav
        """.trimIndent().toByteArray(StandardCharsets.UTF_8)

        // Trigger an exception while resolving the nested .foliaignore to exercise traverse's fallback.
        backend.buildUriErrors["doc_ignore_nested_broken"] = IllegalStateException("provider failed")

        val library = AndroidSafLocalLibrary(backend) { tag, message ->
            warnings.add(tag to message)
        }
        val result = library.scanTree(treeUriString)

        assertEquals(6, result.ignoreRuleCount)
        assertTrue(result.unreadablePaths.isEmpty())
        assertEquals(
            listOf("Music/01.flac", "Music/NestedBrokenIgnore/02.mp3"),
            result.audioTracks.map { it.relativePath },
        )
        assertTrue(
            "Expected structured warning when nested .foliaignore loading fails",
            warnings.any { (_, msg) -> msg.contains("scanTree .foliaignore") && msg.contains("IllegalStateException") },
        )
    }

    @Test
    fun scanTreePropagatesCancellationWhileLoadingFoliaIgnore() {
        val backend = FakeSafDocumentBackend()
        backend.rootDisplayNames["primary:Music"] = "Music"
        backend.childrenByParentId["primary:Music"] = listOf(
            SafRawChildDocument("doc_ignore", ".foliaignore", "text/plain", 32L, 100L),
            SafRawChildDocument("doc_track", "01.mp3", "audio/mpeg", 256L, 100L),
        )
        val ignoreUri = backend.buildDocumentUriUsingTree(treeUri, "doc_ignore").toString()
        backend.openStreamErrors[ignoreUri] = CancellationException("cancelled during ignore read")

        val library = AndroidSafLocalLibrary(backend)
        try {
            library.scanTree(treeUriString)
            fail("Expected CancellationException to propagate out of .foliaignore loading")
        } catch (_: CancellationException) {
            // Expected
        }
    }

    @Test
    fun scanTreeSkipsSelfAndMutualDirectoryCyclesWithoutStackOverflow() {
        val backend = FakeSafDocumentBackend()
        val warnings = mutableListOf<Pair<String, String>>()
        backend.rootDisplayNames["primary:Music"] = "Music"
        backend.childrenByParentId["primary:Music"] = listOf(
            SafRawChildDocument("doc_root_track", "00.mp3", "audio/mpeg", 100L, 10L),
            SafRawChildDocument("primary:Music", "LoopBackToRoot", dirMime, 0L, 0L),
            SafRawChildDocument("dir_a", "AlbumA", dirMime, 0L, 0L),
        )
        backend.childrenByParentId["dir_a"] = listOf(
            SafRawChildDocument("doc_a_track", "01.flac", "audio/flac", 200L, 20L),
            SafRawChildDocument("dir_a", "SelfLoop", dirMime, 0L, 0L),
            SafRawChildDocument("dir_b", "AlbumB", dirMime, 0L, 0L),
        )
        backend.childrenByParentId["dir_b"] = listOf(
            SafRawChildDocument("doc_b_track", "02.mp3", "audio/mpeg", 300L, 30L),
            SafRawChildDocument("dir_a", "MutualLoopToA", dirMime, 0L, 0L),
        )

        val library = AndroidSafLocalLibrary(backend) { tag, message ->
            warnings.add(tag to message)
        }
        val result = library.scanTree(treeUriString)

        assertTrue(result.unreadablePaths.isEmpty())
        assertEquals(
            listOf("Music/00.mp3", "Music/AlbumA/01.flac", "Music/AlbumA/AlbumB/02.mp3"),
            result.audioTracks.map { it.relativePath },
        )
        val cycleWarnings = warnings.filter { (_, msg) -> msg.contains("cyclic or duplicate directory") }
        assertEquals(3, cycleWarnings.size)
        assertTrue(cycleWarnings.all { (tag, _) -> tag == "FoliaSafLocalLibrary" })
        // Warnings must remain sanitized and never leak raw document IDs or folder names.
        assertTrue(
            cycleWarnings.none { (_, msg) ->
                msg.contains("dir_a") || msg.contains("LoopBackToRoot") || msg.contains("SelfLoop") || msg.contains("MutualLoopToA")
            },
        )
    }

    @Test
    fun scanTreeTruncatesDirectoriesExceedingMaxScanDepth() {
        val backend = FakeSafDocumentBackend()
        val warnings = mutableListOf<Pair<String, String>>()
        backend.rootDisplayNames["primary:Music"] = "Music"

        val maxDepth = AndroidSafLocalLibrary.MAX_SCAN_DEPTH
        val totalLevels = maxDepth + 4
        var parentId = "primary:Music"
        for (level in 1..totalLevels) {
            val dirId = "dir_level_$level"
            val children = mutableListOf(
                SafRawChildDocument(dirId, "Level$level", dirMime, 0L, 0L),
            )
            if (level == 1) {
                children.add(SafRawChildDocument("doc_root", "root.mp3", "audio/mpeg", 100L, 1L))
            }
            backend.childrenByParentId[parentId] = children
            parentId = dirId
        }
        // Attach audio files at depth 1, maxDepth, maxDepth + 1, and leaf level
        backend.childrenByParentId["dir_level_1"] = backend.childrenByParentId["dir_level_1"].orEmpty() +
            SafRawChildDocument("doc_depth_1", "d1.mp3", "audio/mpeg", 100L, 1L)
        backend.childrenByParentId["dir_level_$maxDepth"] = backend.childrenByParentId["dir_level_$maxDepth"].orEmpty() +
            SafRawChildDocument("doc_depth_max", "dmax.mp3", "audio/mpeg", 100L, 1L)
        backend.childrenByParentId["dir_level_${maxDepth + 1}"] = backend.childrenByParentId["dir_level_${maxDepth + 1}"].orEmpty() +
            SafRawChildDocument("doc_depth_over", "dover.mp3", "audio/mpeg", 100L, 1L)
        backend.childrenByParentId["dir_level_$totalLevels"] = listOf(
            SafRawChildDocument("doc_depth_leaf", "dleaf.mp3", "audio/mpeg", 100L, 1L),
        )

        val library = AndroidSafLocalLibrary(backend) { tag, message ->
            warnings.add(tag to message)
        }
        val result = library.scanTree(treeUriString)

        assertTrue(result.unreadablePaths.isEmpty())
        val trackNames = result.audioTracks.map { it.fileName }
        assertTrue("Expected root track", "root.mp3" in trackNames)
        assertTrue("Expected depth 1 track", "d1.mp3" in trackNames)
        assertTrue("Expected max-depth track", "dmax.mp3" in trackNames)
        assertFalse("Expected over-depth track to be skipped", "dover.mp3" in trackNames)
        assertFalse("Expected leaf track beyond max depth to be skipped", "dleaf.mp3" in trackNames)
        assertTrue(
            "Expected sanitized max-depth warning",
            warnings.any { (tag, msg) ->
                tag == "FoliaSafLocalLibrary" &&
                    msg.contains("exceeding max depth") &&
                    !msg.contains("Level${maxDepth + 1}")
            },
        )
    }
}
