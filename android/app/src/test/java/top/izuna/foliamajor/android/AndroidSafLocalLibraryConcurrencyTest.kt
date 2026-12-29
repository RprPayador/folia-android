package top.izuna.foliamajor.android

import android.media.MediaMetadataRetriever
import android.net.TestUri
import android.net.Uri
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
import java.io.InputStream
import java.net.URLEncoder
import java.util.Locale
import java.util.concurrent.CancellationException
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong

// Concurrency, cancellation, and benchmark unit tests for AndroidSafLocalLibrary.scanTree.
class AndroidSafLocalLibraryConcurrencyTest {

    private val treeUriString = "content://com.android.externalstorage.documents/tree/primary%3AMusic"
    private val treeUri = TestUri(treeUriString)

    private class FakeMetadataSession(
        private val tags: Map<Int, String?> = emptyMap(),
        private val picture: ByteArray? = null,
        private val onExtractEmbeddedPicture: () -> Unit = {},
        private val onClose: () -> Unit = {},
    ) : SafAudioMetadataSession {
        override fun extractMetadata(keyCode: Int): String? = tags[keyCode]

        override fun extractEmbeddedPicture(): ByteArray? {
            onExtractEmbeddedPicture()
            return picture
        }

        override fun close() {
            onClose()
        }
    }

    private class ConcurrentFakeSafBackend : SafDocumentBackend {
        val childrenByParentId = mutableMapOf<String, List<SafRawChildDocument>>()
        val metadataSessionsByUri = mutableMapOf<String, () -> SafAudioMetadataSession>()
        val metadataOpenCalls = CopyOnWriteArrayList<String>()

        override fun parseUri(uriString: String): Uri = TestUri(uriString)
        override fun takePersistableReadPermission(treeUri: Uri) = Unit
        override fun releasePersistableReadPermission(treeUri: Uri) = Unit
        override fun getPersistedUriPermissions(): List<SafPersistedPermission> = emptyList()
        override fun getTreeDocumentId(treeUri: Uri): String =
            requireNotNull(AndroidLocalLibraryHelper.parseSafTreeUri(treeUri.toString())).treeDocumentId

        override fun buildDocumentUriUsingTree(treeUri: Uri, documentId: String): Uri {
            val encodedDocId = URLEncoder.encode(documentId, "UTF-8").replace("+", "%20")
            return TestUri("$treeUri/document/$encodedDocId")
        }

        override fun queryRootDisplayName(treeUri: Uri, treeDocId: String): String = "Music"
        override fun isTreeRootReadable(treeUri: Uri, treeDocId: String): Boolean = true

        override fun listChildDocuments(
            treeUri: Uri,
            parentDocId: String,
            checkCancelled: () -> Unit,
        ): List<SafRawChildDocument> {
            checkCancelled()
            return childrenByParentId[parentDocId].orEmpty()
        }

        override fun openInputStream(documentUri: Uri): InputStream? = null

        override fun openAudioMetadataSession(documentUri: Uri): SafAudioMetadataSession {
            metadataOpenCalls.add(documentUri.toString())
            val factory = metadataSessionsByUri[documentUri.toString()] ?: return FakeMetadataSession()
            return factory()
        }
    }

    private fun populateTracks(
        backend: ConcurrentFakeSafBackend,
        trackCount: Int,
        padWidth: Int = 2,
        extension: String = "flac",
        mimeType: String = "audio/flac",
    ) {
        backend.childrenByParentId["primary:Music"] = (1..trackCount).map { idx ->
            val padded = idx.toString().padStart(padWidth, '0')
            SafRawChildDocument("doc_$padded", "track_$padded.$extension", mimeType, 1000L + idx, 5000L)
        }
    }

    private fun buildBenchmarkBackend(
        trackCount: Int,
        simulatedIpcDelayMs: Long,
        coverPayloadBytes: Int,
        pictureCalls: AtomicInteger,
        allocatedBytes: AtomicLong,
    ): ConcurrentFakeSafBackend {
        val backend = ConcurrentFakeSafBackend()
        populateTracks(backend, trackCount, padWidth = 3)
        for (idx in 1..trackCount) {
            val padded = idx.toString().padStart(3, '0')
            val docUri = backend.buildDocumentUriUsingTree(treeUri, "doc_$padded").toString()
            backend.metadataSessionsByUri[docUri] = {
                Thread.sleep(simulatedIpcDelayMs)
                FakeMetadataSession(
                    tags = mapOf(
                        MediaMetadataRetriever.METADATA_KEY_DURATION to "180000",
                        MediaMetadataRetriever.METADATA_KEY_BITRATE to "900000",
                        MediaMetadataRetriever.METADATA_KEY_TITLE to "Song $padded",
                    ),
                    picture = ByteArray(coverPayloadBytes),
                    onExtractEmbeddedPicture = {
                        pictureCalls.incrementAndGet()
                        allocatedBytes.addAndGet(coverPayloadBytes.toLong())
                    },
                )
            }
        }
        return backend
    }

    @Test
    fun scanTreeExtractsUncachedMetadataConcurrentlyPreservingOrderClosingSessionsAndMonotonicProgress() {
        val backend = ConcurrentFakeSafBackend()
        val totalTracks = 16
        populateTracks(backend, totalTracks)

        val knownSignatures = (1..4).associate { idx ->
            val padded = idx.toString().padStart(2, '0')
            val path = "Music/track_$padded.flac"
            path to "$path::${1000L + idx}::5000"
        }

        val activeSessions = AtomicInteger(0)
        val peakConcurrency = AtomicInteger(0)
        val openedCount = AtomicInteger(0)
        val closedCount = AtomicInteger(0)
        val pictureExtractCalls = AtomicInteger(0)

        for (idx in 1..totalTracks) {
            val padded = idx.toString().padStart(2, '0')
            val docUri = backend.buildDocumentUriUsingTree(treeUri, "doc_$padded").toString()
            backend.metadataSessionsByUri[docUri] = {
                val active = activeSessions.incrementAndGet()
                peakConcurrency.accumulateAndGet(active, ::maxOf)
                openedCount.incrementAndGet()
                Thread.sleep(((totalTracks - idx) % 4 + 1) * 12L)
                FakeMetadataSession(
                    tags = mapOf(
                        MediaMetadataRetriever.METADATA_KEY_DURATION to "${idx * 1000}",
                        MediaMetadataRetriever.METADATA_KEY_TITLE to "Title $padded",
                    ),
                    picture = ByteArray(1024),
                    onExtractEmbeddedPicture = { pictureExtractCalls.incrementAndGet() },
                    onClose = {
                        activeSessions.decrementAndGet()
                        closedCount.incrementAndGet()
                    },
                )
            }
        }

        val progressEvents = CopyOnWriteArrayList<Triple<Int, Int, String>>()
        // Passing 16 must still be clamped to MAX_METADATA_CONCURRENCY (4).
        val result = AndroidSafLocalLibrary(backend, metadataConcurrency = 16).scanTree(
            treeUriString = treeUriString,
            knownSignatures = knownSignatures,
            onProgress = { completed, total, folder -> progressEvents.add(Triple(completed, total, folder)) },
        )

        val expectedPaths = (1..totalTracks).map { "Music/track_${it.toString().padStart(2, '0')}.flac" }
        assertEquals(expectedPaths, result.audioTracks.map { it.relativePath })
        assertTrue("Expected concurrent extraction (peak=${peakConcurrency.get()})", peakConcurrency.get() >= 2)
        assertTrue("Concurrency must stay bounded at <= 4 (peak=${peakConcurrency.get()})", peakConcurrency.get() <= 4)
        assertEquals(12, openedCount.get())
        assertEquals(12, closedCount.get())
        assertEquals(0, activeSessions.get())
        assertEquals(0, pictureExtractCalls.get())
        assertEquals(12, backend.metadataOpenCalls.size)

        assertTrue(result.audioTracks.take(4).all { it.reused })
        result.audioTracks.drop(4).forEachIndexed { offset, track ->
            val padded = (offset + 5).toString().padStart(2, '0')
            assertFalse(track.reused)
            assertEquals("Title $padded", track.title)
            assertNull(track.hasEmbeddedCover)
        }
        assertEquals(
            listOf(Triple(0, 16, "Music"), Triple(5, 16, "Music"), Triple(10, 16, "Music"), Triple(15, 16, "Music"), Triple(16, 16, "Music")),
            progressEvents.toList(),
        )
    }

    @Test
    fun scanTreeCancelsConcurrentWorkersClosesAllOpenedSessionsAndStopsProgress() {
        val backend = ConcurrentFakeSafBackend()
        val totalTracks = 24
        populateTracks(backend, totalTracks, extension = "mp3", mimeType = "audio/mpeg")

        val cancelled = AtomicBoolean(false)
        val workersEntered = CountDownLatch(4)
        val openedCount = AtomicInteger(0)
        val closedCount = AtomicInteger(0)
        val progressAfterCancel = AtomicInteger(0)

        for (idx in 1..totalTracks) {
            val padded = idx.toString().padStart(2, '0')
            val docUri = backend.buildDocumentUriUsingTree(treeUri, "doc_$padded").toString()
            backend.metadataSessionsByUri[docUri] = {
                openedCount.incrementAndGet()
                workersEntered.countDown()
                FakeMetadataSession(
                    tags = mapOf(MediaMetadataRetriever.METADATA_KEY_TITLE to "Track $padded"),
                    onClose = { closedCount.incrementAndGet() },
                )
            }
        }

        val cancelTriggerThread = Thread {
            if (workersEntered.await(5, TimeUnit.SECONDS)) {
                cancelled.set(true)
            }
        }.apply {
            isDaemon = true
            start()
        }

        val library = AndroidSafLocalLibrary(backend, metadataConcurrency = 4)
        try {
            library.scanTree(
                treeUriString = treeUriString,
                isCancelled = { cancelled.get() },
                onProgress = { _, _, _ ->
                    if (cancelled.get()) {
                        progressAfterCancel.incrementAndGet()
                    }
                },
            )
            fail("Expected CancellationException during concurrent metadata extraction")
        } catch (_: CancellationException) {
            // Expected
        } finally {
            cancelTriggerThread.join(2000)
        }

        assertEquals("Every opened metadata session must be closed on cancellation", openedCount.get(), closedCount.get())
        assertEquals("No progress callbacks may fire after cancellation", 0, progressAfterCancel.get())
    }

    @Test
    fun benchmarkConcurrentMetadataExtractionAndSkippedEmbeddedCoverVsSingleThreadBaseline() {
        val trackCount = 100
        val simulatedIpcDelayMs = 15L
        val coverPayloadBytes = 256 * 1024

        // 1) Baseline simulation: single-threaded sequential + extractEmbeddedPicture() per track.
        val baselinePictureCalls = AtomicInteger(0)
        val baselineAllocatedBytes = AtomicLong(0L)
        val baselineBackend = buildBenchmarkBackend(
            trackCount,
            simulatedIpcDelayMs,
            coverPayloadBytes,
            baselinePictureCalls,
            baselineAllocatedBytes,
        )
        val baselineStartNs = System.nanoTime()
        for (idx in 1..trackCount) {
            val padded = idx.toString().padStart(3, '0')
            val docUri = baselineBackend.buildDocumentUriUsingTree(treeUri, "doc_$padded")
            baselineBackend.openAudioMetadataSession(docUri).use { session ->
                session.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)
                session.extractMetadata(MediaMetadataRetriever.METADATA_KEY_BITRATE)
                session.extractMetadata(MediaMetadataRetriever.METADATA_KEY_TITLE)
                session.extractEmbeddedPicture()
            }
        }
        val baselineMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - baselineStartNs)

        // 2) Optimized implementation: 4-thread bounded concurrency + skipped extractEmbeddedPicture().
        val optimizedPictureCalls = AtomicInteger(0)
        val optimizedAllocatedBytes = AtomicLong(0L)
        val optimizedBackend = buildBenchmarkBackend(
            trackCount,
            simulatedIpcDelayMs,
            coverPayloadBytes,
            optimizedPictureCalls,
            optimizedAllocatedBytes,
        )
        val optimizedStartNs = System.nanoTime()
        val optimizedResult = AndroidSafLocalLibrary(optimizedBackend, metadataConcurrency = 4).scanTree(treeUriString)
        val optimizedMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - optimizedStartNs)

        val speedup = baselineMs.toDouble() / optimizedMs.coerceAtLeast(1L).toDouble()
        println(
            "[SAF Benchmark] tracks=$trackCount baselineMs=$baselineMs optimizedMs=$optimizedMs " +
                "speedup=${"%.2f".format(Locale.US, speedup)}x " +
                "baselinePictureCalls=${baselinePictureCalls.get()} baselineCoverBytes=${baselineAllocatedBytes.get()} " +
                "optimizedPictureCalls=${optimizedPictureCalls.get()} optimizedCoverBytes=${optimizedAllocatedBytes.get()}",
        )

        assertEquals(trackCount, optimizedResult.audioTracks.size)
        assertEquals(trackCount, baselinePictureCalls.get())
        assertEquals(trackCount.toLong() * coverPayloadBytes, baselineAllocatedBytes.get())
        assertEquals(0, optimizedPictureCalls.get())
        assertEquals(0L, optimizedAllocatedBytes.get())
        assertTrue(
            "Expected >= 2.5x speedup with 4-way concurrency (baseline=${baselineMs}ms, optimized=${optimizedMs}ms, speedup=${speedup}x)",
            speedup >= 2.5,
        )
    }
}
