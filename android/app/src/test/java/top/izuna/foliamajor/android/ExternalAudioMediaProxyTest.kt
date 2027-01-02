package top.izuna.foliamajor.android

import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assume
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder
import top.izuna.foliamajor.android.local.AndroidLocalLibraryHelper
import top.izuna.foliamajor.android.local.AndroidLocalMediaProxy
import top.izuna.foliamajor.android.local.ExternalAudioStageResult
import top.izuna.foliamajor.android.local.ExternalAudioStagingStore
import top.izuna.foliamajor.android.local.ExtractedExternalAudioMetadata
import top.izuna.foliamajor.android.local.LocalMediaDataSource
import top.izuna.foliamajor.android.local.LocalMediaFileMeta
import top.izuna.foliamajor.android.local.OpenedLocalMediaStream
import java.io.ByteArrayInputStream
import java.io.File
import java.io.FileInputStream
import java.io.IOException
import java.net.URLEncoder
import java.nio.ByteBuffer
import java.nio.MappedByteBuffer
import java.nio.channels.FileChannel
import java.nio.channels.FileLock
import java.nio.channels.ReadableByteChannel
import java.nio.channels.WritableByteChannel
import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.util.concurrent.atomic.AtomicBoolean

class ExternalAudioMediaProxyTest {

    @get:Rule
    val tempFolder = TemporaryFolder()

    private class FakeDataSource : LocalMediaDataSource {
        override fun getAuthorizedTreeUris(): Set<String> = emptySet()

        override fun queryFileMeta(documentUri: String): LocalMediaFileMeta? = null

        override fun openStream(documentUri: String, startOffset: Long): OpenedLocalMediaStream? = null

        override fun extractEmbeddedCover(documentUri: String): ByteArray? = null
    }

    private fun buildExternalProxyQuery(documentUri: String, kind: String? = null): String {
        val tree = URLEncoder.encode(AndroidLocalLibraryHelper.EXTERNAL_AUDIO_TREE_URI, StandardCharsets.UTF_8.name())
        val doc = URLEncoder.encode(documentUri, StandardCharsets.UTF_8.name())
        val kindParam = if (kind != null) "&kind=$kind" else ""
        return "treeUri=$tree&documentUri=$doc$kindParam"
    }

    @Test
    fun servesStagedExternalAudioWithRangeHeadCoverAndSurvivesProxyRestart() {
        val cacheDir = tempFolder.newFolder("proxy-staged-audio")
        val audioBytes = "0123456789ABCDEF".toByteArray(StandardCharsets.UTF_8)
        val coverBytes = byteArrayOf(0xFF.toByte(), 0xD8.toByte(), 0xFF.toByte(), 0xE0.toByte())

        val stagingStore = ExternalAudioStagingStore(
            cacheDir = cacheDir,
            metadataExtractor = {
                ExtractedExternalAudioMetadata(
                    durationMs = 123_000L,
                    title = "Track One",
                    artist = "Artist One",
                    album = "Album One",
                    hasEmbeddedCover = true,
                )
            },
            coverExtractor = { coverBytes },
        )
        val proxy = AndroidLocalMediaProxy(
            dataSource = FakeDataSource(),
            externalAudioStagingStore = stagingStore,
        )

        val staged = stagingStore.stageStream(
            sourceUri = "content://com.android.providers.media.documents/document/audio%3A101",
            displayName = "track.flac",
            mimeType = "audio/flac",
            openInputStream = { ByteArrayInputStream(audioBytes) },
        ) as ExternalAudioStageResult.Success
        val stagedUri = staged.entry.stagedUri

        // 1) Unknown staged URI must return 403 Forbidden.
        val unknownStaged = "folia-external-audio://staged/0123456789abcdef0123456789abcdef"
        assertEquals(403, proxy.handleRequest("GET", buildExternalProxyQuery(unknownStaged), emptyMap()).statusCode)
        assertTrue(proxy.isAuthorizedExternalAudioUri(stagedUri))
        assertFalse(proxy.isAuthorizedExternalAudioUri(unknownStaged))

        // 2) Full GET returns 200 with full bytes.
        val fullResponse = proxy.handleRequest("GET", buildExternalProxyQuery(stagedUri), emptyMap())
        assertEquals(200, fullResponse.statusCode)
        assertEquals("audio/flac", fullResponse.mimeType)
        assertArrayEquals(audioBytes, fullResponse.stream?.readBytes() ?: fullResponse.body)

        // 3) HEAD returns 200 with Content-Length.
        val headResponse = proxy.handleRequest("HEAD", buildExternalProxyQuery(stagedUri), emptyMap())
        assertEquals(200, headResponse.statusCode)
        assertEquals(audioBytes.size.toString(), headResponse.headers["Content-Length"])

        // 4) Range GET returns 206 Partial Content.
        val rangeResponse = proxy.handleRequest(
            "GET",
            buildExternalProxyQuery(stagedUri),
            mapOf("Range" to "bytes=4-9"),
        )
        assertEquals(206, rangeResponse.statusCode)
        assertEquals("bytes 4-9/16", rangeResponse.headers["Content-Range"])
        assertArrayEquals("456789".toByteArray(StandardCharsets.UTF_8), rangeResponse.stream?.readBytes() ?: rangeResponse.body)

        // 5) Embedded cover returns 200 with image bytes.
        val coverResponse = proxy.handleRequest(
            "GET",
            buildExternalProxyQuery(stagedUri, kind = "embeddedCover"),
            emptyMap(),
        )
        assertEquals(200, coverResponse.statusCode)
        assertArrayEquals(coverBytes, coverResponse.stream?.readBytes() ?: coverResponse.body)

        // 6) Simulate process/Activity restart: brand new store + brand new proxy still serve 200, 206, and cover.
        val restartedStore = ExternalAudioStagingStore(
            cacheDir = cacheDir,
            metadataExtractor = { ExtractedExternalAudioMetadata(hasEmbeddedCover = true) },
            coverExtractor = { coverBytes },
        )
        val restartedProxy = AndroidLocalMediaProxy(
            dataSource = FakeDataSource(),
            externalAudioStagingStore = restartedStore,
        )
        val afterRestartRange = restartedProxy.handleRequest(
            "GET",
            buildExternalProxyQuery(stagedUri),
            mapOf("Range" to "bytes=0-3"),
        )
        assertEquals(206, afterRestartRange.statusCode)
        assertArrayEquals("0123".toByteArray(StandardCharsets.UTF_8), afterRestartRange.stream?.readBytes() ?: afterRestartRange.body)
        val afterRestartCover = restartedProxy.handleRequest(
            "GET",
            buildExternalProxyQuery(stagedUri, kind = "embeddedCover"),
            emptyMap(),
        )
        assertEquals(200, afterRestartCover.statusCode)
        assertArrayEquals(coverBytes, afterRestartCover.stream?.readBytes() ?: afterRestartCover.body)

        // 7) Clearing staged external audio revokes access back to 403.
        restartedProxy.clearAuthorizedExternalAudioUris()
        assertEquals(403, restartedProxy.handleRequest("GET", buildExternalProxyQuery(stagedUri), emptyMap()).statusCode)
    }

    @Test
    fun rejectsFileUrisAndTraversalWith403() {
        val cacheDir = tempFolder.newFolder("proxy-security")
        val privateFile = tempFolder.newFile("private_prefs.xml").apply { writeText("<secret/>") }
        val stagingStore = ExternalAudioStagingStore(
            cacheDir = cacheDir,
            metadataExtractor = { ExtractedExternalAudioMetadata() },
            coverExtractor = { null },
        )
        val proxy = AndroidLocalMediaProxy(
            dataSource = FakeDataSource(),
            externalAudioStagingStore = stagingStore,
        )

        val forbiddenUris = listOf(
            "",
            "file://${privateFile.absolutePath}",
            "file:///data/data/top.izuna.foliamajor.android/shared_prefs/auth.xml",
            "file:///sdcard/../etc/passwd",
            "https://example.com/song.mp3",
            "content://com.android.providers.media.documents/document/audio%3A101",
            "folia-external-audio://staged/../../etc/passwd",
        )
        for (uri in forbiddenUris) {
            assertEquals("Expected 403 for $uri", 403, proxy.handleRequest("GET", buildExternalProxyQuery(uri), emptyMap()).statusCode)
        }
    }

    @Test
    fun rejectsSymlinkEscapesWith403() {
        val cacheDir = tempFolder.newFolder("proxy-symlink-security")
        val privateFile = tempFolder.newFile("private_prefs_symlink.xml").apply { writeText("<secret/>") }
        val stagingStore = ExternalAudioStagingStore(
            cacheDir = cacheDir,
            metadataExtractor = { ExtractedExternalAudioMetadata() },
            coverExtractor = { null },
        )
        val proxy = AndroidLocalMediaProxy(
            dataSource = FakeDataSource(),
            externalAudioStagingStore = stagingStore,
        )

        // Stage a valid entry, then swap its file on disk with a symlink outside stagingDir.
        val staged = stagingStore.stageStream(
            sourceUri = "content://com.android.providers.media.documents/document/audio%3A102",
            displayName = "legit.mp3",
            mimeType = "audio/mpeg",
            openInputStream = { ByteArrayInputStream("audio-data".toByteArray()) },
        ) as ExternalAudioStageResult.Success
        val stagedFile = File(File(cacheDir, ExternalAudioStagingStore.STAGING_CACHE_SUBDIR), staged.entry.fileName)
        assertTrue(stagedFile.delete())
        try {
            Files.createSymbolicLink(stagedFile.toPath(), privateFile.toPath())
        } catch (err: Exception) {
            Assume.assumeTrue(
                "Skipping symlink proxy assertion without OS symlink privileges: ${err.message}",
                false,
            )
        }

        assertEquals(403, proxy.handleRequest("GET", buildExternalProxyQuery(staged.entry.stagedUri), emptyMap()).statusCode)
    }

    @Test
    fun protectedMultiTrackExternalQueueSurvivesCacheCleanupAndReturns200() {
        val cacheDir = tempFolder.newFolder("proxy-protected-queue")
        val stagingStore = ExternalAudioStagingStore(
            cacheDir = cacheDir,
            metadataExtractor = { ExtractedExternalAudioMetadata(durationMs = 180_000L, title = "Track") },
            coverExtractor = { null },
        )
        val proxy = AndroidLocalMediaProxy(
            dataSource = FakeDataSource(),
            externalAudioStagingStore = stagingStore,
        )

        val queueEntries = (1..4).map { idx ->
            (stagingStore.stageStream(
                sourceUri = "content://com.android.providers.media.documents/document/audio%3A$idx",
                displayName = "track-$idx.mp3",
                mimeType = "audio/mpeg",
                openInputStream = { ByteArrayInputStream("audio-bytes-$idx".toByteArray(StandardCharsets.UTF_8)) },
            ) as ExternalAudioStageResult.Success).entry
        }
        val unprotectedEntry = (stagingStore.stageStream(
            sourceUri = "content://com.android.providers.media.documents/document/audio%3A999",
            displayName = "stale.mp3",
            mimeType = "audio/mpeg",
            openInputStream = { ByteArrayInputStream("stale-audio-bytes".toByteArray(StandardCharsets.UTF_8)) },
        ) as ExternalAudioStageResult.Success).entry

        try {
            FoliaAndroidPlugin.setActiveExternalAudioIds(queueEntries.map { it.id })
            FoliaAndroidPlugin.clearAppOwnedCacheDirectory(
                cacheDir = cacheDir,
                activeExternalAudioIds = FoliaAndroidPlugin.activeExternalAudioIdsSnapshot(),
            )

            for ((idx, entry) in queueEntries.withIndex()) {
                val response = proxy.handleRequest("GET", buildExternalProxyQuery(entry.stagedUri), emptyMap())
                assertEquals("Expected HTTP 200 for protected queue track ${idx + 1}", 200, response.statusCode)
                assertArrayEquals(
                    "audio-bytes-${idx + 1}".toByteArray(StandardCharsets.UTF_8),
                    response.stream?.readBytes() ?: response.body,
                )
            }

            val staleResponse = proxy.handleRequest("GET", buildExternalProxyQuery(unprotectedEntry.stagedUri), emptyMap())
            assertEquals("Expected HTTP 403 for unprotected evicted track", 403, staleResponse.statusCode)
        } finally {
            FoliaAndroidPlugin.clearActiveExternalAudioIds()
        }
    }

    @Test
    fun closesFileInputStreamWhenStagedExternalAudioSeekFails() {
        val cacheDir = tempFolder.newFolder("proxy-seek-failure-close")
        val stagingStore = ExternalAudioStagingStore(
            cacheDir = cacheDir,
            metadataExtractor = { ExtractedExternalAudioMetadata(durationMs = 10_000L, title = "Seek Fail") },
            coverExtractor = { null },
        )
        val staged = stagingStore.stageStream(
            sourceUri = "content://com.android.providers.media.documents/document/audio%3A777",
            displayName = "seekfail.flac",
            mimeType = "audio/flac",
            openInputStream = { ByteArrayInputStream("0123456789ABCDEF".toByteArray(StandardCharsets.UTF_8)) },
        ) as ExternalAudioStageResult.Success

        class FailingPositionFileChannel : FileChannel() {
            override fun position(newPosition: Long): FileChannel {
                throw IOException("simulated seek failure at $newPosition")
            }

            override fun position(): Long = 0L
            override fun read(dst: ByteBuffer?): Int = -1
            override fun read(dsts: Array<out ByteBuffer>?, offset: Int, length: Int): Long = -1L
            override fun read(dst: ByteBuffer?, position: Long): Int = -1
            override fun write(src: ByteBuffer?): Int = 0
            override fun write(srcs: Array<out ByteBuffer>?, offset: Int, length: Int): Long = 0L
            override fun write(src: ByteBuffer?, position: Long): Int = 0
            override fun size(): Long = 16L
            override fun truncate(size: Long): FileChannel = this
            override fun force(metaData: Boolean) = Unit
            override fun transferTo(position: Long, count: Long, target: WritableByteChannel?): Long = 0L
            override fun transferFrom(src: ReadableByteChannel?, position: Long, count: Long): Long = 0L
            override fun map(mode: MapMode?, position: Long, size: Long): MappedByteBuffer {
                throw UnsupportedOperationException()
            }

            override fun lock(position: Long, size: Long, shared: Boolean): FileLock {
                throw UnsupportedOperationException()
            }

            override fun tryLock(position: Long, size: Long, shared: Boolean): FileLock? = null
            override fun implCloseChannel() = Unit
        }

        // Case 1: position(startOffset) throws IOException -> FileInputStream must be closed and proxy returns 404
        val closedFirst = AtomicBoolean(false)
        val warnings = mutableListOf<Pair<String, String>>()
        val proxy = AndroidLocalMediaProxy(
            dataSource = FakeDataSource(),
            externalAudioStagingStore = stagingStore,
        ).apply {
            warnLogger = { tag, message -> warnings.add(tag to message) }
            stagedFileStreamOpener = { file ->
                object : FileInputStream(file) {
                    override fun getChannel(): FileChannel = FailingPositionFileChannel()
                    override fun close() {
                        closedFirst.set(true)
                        super.close()
                    }
                }
            }
        }

        val rangeRes = proxy.handleRequest(
            "GET",
            buildExternalProxyQuery(staged.entry.stagedUri),
            mapOf("Range" to "bytes=4-9"),
        )
        assertEquals(404, rangeRes.statusCode)
        assertTrue("Expected FileInputStream to be closed on seek failure", closedFirst.get())
        assertTrue(
            warnings.any { (tag, msg) ->
                tag == "FoliaLocalMediaProxy" &&
                    msg.contains("openResolvedStream") &&
                    msg.contains("startOffset=4") &&
                    msg.contains("IOException")
            },
        )

        // Case 2: close() itself also throws during cleanup -> still safely falls back to 404 without throwing
        val closedSecond = AtomicBoolean(false)
        proxy.stagedFileStreamOpener = { file ->
            object : FileInputStream(file) {
                override fun getChannel(): FileChannel = FailingPositionFileChannel()
                override fun close() {
                    closedSecond.set(true)
                    super.close()
                    throw IOException("simulated close failure")
                }
            }
        }
        val secondRes = proxy.handleRequest(
            "GET",
            buildExternalProxyQuery(staged.entry.stagedUri),
            mapOf("Range" to "bytes=2-5"),
        )
        assertEquals(404, secondRes.statusCode)
        assertTrue("Expected close() to be invoked even when it throws", closedSecond.get())
    }
}
