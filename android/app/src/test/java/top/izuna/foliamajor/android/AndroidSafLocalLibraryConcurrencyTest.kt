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
import top.izuna.foliamajor.android.local.AndroidSafLocalLibrary
import top.izuna.foliamajor.android.local.SafAudioMetadataSession
import top.izuna.foliamajor.android.local.SafDocumentBackend
import top.izuna.foliamajor.android.local.SafPersistedPermission
import top.izuna.foliamajor.android.local.SafRawChildDocument
import java.io.InputStream
import java.util.Collections
import java.util.Locale
import java.util.concurrent.CancellationException
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong

// SAF 并发元数据提取、取消收敛、封面延迟探测与前后基线对比的 JVM 单元测试。
class AndroidSafLocalLibraryConcurrencyTest {

    private val treeUriString = "content://com.android.externalstorage.documents/tree/primary%3AMusic"

    private class StubSafBackend(
        private val children: List<SafRawChildDocument>,
        private val sessionFactory: (String) -> SafAudioMetadataSession,
    ) : SafDocumentBackend {
        override fun parseUri(uriString: String): Uri = TestUri(uriString)
        override fun takePersistableReadPermission(treeUri: Uri) = Unit
        override fun releasePersistableReadPermission(treeUri: Uri) = Unit
        override fun getPersistedUriPermissions(): List<SafPersistedPermission> = emptyList()
        override fun getTreeDocumentId(treeUri: Uri): String = "primary:Music"
        override fun buildDocumentUriUsingTree(treeUri: Uri, documentId: String): Uri =
            TestUri("$treeUri/document/$documentId")
        override fun queryRootDisplayName(treeUri: Uri, treeDocId: String): String = "Music"
        override fun isTreeRootReadable(treeUri: Uri, treeDocId: String): Boolean = true
        override fun listChildDocuments(
            treeUri: Uri,
            parentDocId: String,
            checkCancelled: () -> Unit,
        ): List<SafRawChildDocument> {
            checkCancelled()
            return children
        }
        override fun openInputStream(documentUri: Uri): InputStream? = null
        override fun openAudioMetadataSession(documentUri: Uri): SafAudioMetadataSession =
            sessionFactory(documentUri.toString())
    }

    private fun buildTrackChildren(count: Int, ext: String = "flac", mime: String = "audio/flac"): List<SafRawChildDocument> =
        (1..count).map { idx ->
            val name = String.format(Locale.US, "%03d.%s", idx, ext)
            SafRawChildDocument("doc_$idx", name, mime, 2000L + idx, 9000L)
        }

    private fun createSimpleSession(
        tags: Map<Int, String?>,
        onExtractPicture: () -> Unit = {},
        onClose: () -> Unit = {},
        onExtractMetadata: (Int) -> Unit = {},
    ): SafAudioMetadataSession = object : SafAudioMetadataSession {
        override fun extractMetadata(keyCode: Int): String? {
            onExtractMetadata(keyCode)
            return tags[keyCode]
        }

        override fun extractEmbeddedPicture(): ByteArray? {
            onExtractPicture()
            return ByteArray(1024) { 1 }
        }

        override fun close() {
            onClose()
        }
    }

    @Test
    fun scanTreeExtractsMetadataConcurrentlyPreservingOrderBoundingConcurrencyAndSkippingEmbeddedPictures() {
        val totalTracks = 24
        val knownSignatures = (1..totalTracks)
            .filter { it % 6 == 0 }
            .associate { idx ->
                val rel = String.format(Locale.US, "Music/%03d.flac", idx)
                rel to "$rel::${2000L + idx}::9000"
            }

        val activeSessions = AtomicInteger(0)
        val peakActiveSessions = AtomicInteger(0)
        val openedCount = AtomicInteger(0)
        val closedCount = AtomicInteger(0)
        val embeddedPictureCalls = AtomicInteger(0)

        val backend = StubSafBackend(buildTrackChildren(totalTracks)) { uri ->
            val idx = uri.substringAfterLast("doc_").toInt()
            openedCount.incrementAndGet()
            val current = activeSessions.incrementAndGet()
            peakActiveSessions.accumulateAndGet(current, ::maxOf)
            Thread.sleep(((totalTracks - idx) % 4 + 1) * 5L)
            createSimpleSession(
                tags = mapOf(
                    MediaMetadataRetriever.METADATA_KEY_DURATION to "${idx * 1000}",
                    MediaMetadataRetriever.METADATA_KEY_TITLE to "Track $idx",
                ),
                onExtractPicture = { embeddedPictureCalls.incrementAndGet() },
                onClose = {
                    activeSessions.decrementAndGet()
                    closedCount.incrementAndGet()
                },
            )
        }

        val progressCompleted = Collections.synchronizedList(mutableListOf<Int>())
        // Pass concurrency=16 to also verify clamping to MAX_METADATA_CONCURRENCY (4).
        val result = AndroidSafLocalLibrary(backend, metadataConcurrency = 16).scanTree(
            treeUriString = treeUriString,
            knownSignatures = knownSignatures,
            onProgress = { completed, total, folder ->
                assertEquals(totalTracks, total)
                assertEquals("Music", folder)
                progressCompleted.add(completed)
            },
        )

        assertEquals(totalTracks, result.audioTracks.size)
        val expectedPaths = (1..totalTracks).map { String.format(Locale.US, "Music/%03d.flac", it) }
        assertEquals(expectedPaths, result.audioTracks.map { it.relativePath })
        for (idx in 1..totalTracks) {
            val track = result.audioTracks[idx - 1]
            if (idx % 6 == 0) {
                assertTrue("Track $idx should be reused", track.reused)
                assertNull(track.title)
            } else {
                assertFalse("Track $idx should not be reused", track.reused)
                assertEquals("Track $idx", track.title)
                assertEquals(idx * 1000L, track.durationMs)
                assertNull(track.hasEmbeddedCover)
            }
        }

        val expectedUncached = totalTracks - knownSignatures.size
        assertEquals(expectedUncached, openedCount.get())
        assertEquals(expectedUncached, closedCount.get())
        assertEquals(0, activeSessions.get())
        assertTrue("Expected concurrent execution (>1 active session)", peakActiveSessions.get() > 1)
        assertTrue(
            "Expected bounded concurrency <= ${AndroidSafLocalLibrary.MAX_METADATA_CONCURRENCY}",
            peakActiveSessions.get() <= AndroidSafLocalLibrary.MAX_METADATA_CONCURRENCY,
        )
        assertEquals(0, embeddedPictureCalls.get())

        assertTrue(progressCompleted.size >= 2)
        assertEquals(0, progressCompleted.first())
        assertEquals(totalTracks, progressCompleted.last())
        for (i in 1 until progressCompleted.size) {
            assertTrue("Progress must be strictly increasing", progressCompleted[i] > progressCompleted[i - 1])
        }
    }

    @Test
    fun scanTreeConcurrentCancellationStopsUnstartedTasksClosesAllSessionsAndHaltsProgress() {
        val totalTracks = 32
        val workersEntered = CountDownLatch(4)
        val releaseWorkers = CountDownLatch(1)
        val cancelled = AtomicBoolean(false)
        val openedCount = AtomicInteger(0)
        val closedCount = AtomicInteger(0)
        val progressAfterCancel = AtomicInteger(0)

        val backend = StubSafBackend(buildTrackChildren(totalTracks, ext = "mp3", mime = "audio/mpeg")) { uri ->
            val idx = uri.substringAfterLast("doc_").toInt()
            openedCount.incrementAndGet()
            createSimpleSession(
                tags = mapOf(MediaMetadataRetriever.METADATA_KEY_TITLE to "Track $idx"),
                onClose = { closedCount.incrementAndGet() },
                onExtractMetadata = {
                    workersEntered.countDown()
                    try {
                        releaseWorkers.await(5, TimeUnit.SECONDS)
                    } catch (_: InterruptedException) {
                        Thread.currentThread().interrupt()
                    }
                },
            )
        }

        val cancelTriggerThread = Thread {
            if (workersEntered.await(5, TimeUnit.SECONDS)) {
                cancelled.set(true)
                releaseWorkers.countDown()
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
            releaseWorkers.countDown()
            cancelTriggerThread.join(2_000)
        }

        val deadline = System.currentTimeMillis() + 2_000L
        while (closedCount.get() < openedCount.get() && System.currentTimeMillis() < deadline) {
            Thread.sleep(10)
        }
        assertEquals("Every opened metadata session must be closed after cancellation", openedCount.get(), closedCount.get())
        assertTrue("Cancellation must stop unstarted tasks (opened=${openedCount.get()})", openedCount.get() < totalTracks)
        assertEquals("No progress callbacks may fire after cancellation", 0, progressAfterCancel.get())
    }

    @Test
    fun benchmarkConcurrentMetadataScanWithoutEmbeddedPictureVsSequentialBaseline() {
        val trackCount = 100
        val simulatedIpcDelayMs = 15L
        val simulatedCoverBytes = 256 * 1024
        val children = buildTrackChildren(trackCount)

        fun createBenchmarkBackend(
            simulateLegacyEmbeddedCoverRead: Boolean,
            coverCalls: AtomicInteger,
            coverBytes: AtomicLong,
        ): StubSafBackend = StubSafBackend(children) { uri ->
            val idx = uri.substringAfterLast("doc_").toInt()
            Thread.sleep(simulatedIpcDelayMs)
            if (simulateLegacyEmbeddedCoverRead) {
                coverCalls.incrementAndGet()
                val bytes = ByteArray(simulatedCoverBytes) { 0x2A }
                coverBytes.addAndGet(bytes.size.toLong())
            }
            createSimpleSession(
                tags = mapOf(
                    MediaMetadataRetriever.METADATA_KEY_DURATION to "${180_000 + idx}",
                    MediaMetadataRetriever.METADATA_KEY_BITRATE to "920000",
                    MediaMetadataRetriever.METADATA_KEY_TITLE to "Song $idx",
                ),
                onExtractPicture = {
                    coverCalls.incrementAndGet()
                    coverBytes.addAndGet(simulatedCoverBytes.toLong())
                },
            )
        }

        val baselineCoverCalls = AtomicInteger(0)
        val baselineCoverBytes = AtomicLong(0L)
        val baselineStartNs = System.nanoTime()
        val baselineResult = AndroidSafLocalLibrary(
            backend = createBenchmarkBackend(true, baselineCoverCalls, baselineCoverBytes),
            metadataConcurrency = 1,
        ).scanTree(treeUriString)
        val baselineMs = (System.nanoTime() - baselineStartNs) / 1_000_000.0

        val optimizedCoverCalls = AtomicInteger(0)
        val optimizedCoverBytes = AtomicLong(0L)
        val optimizedStartNs = System.nanoTime()
        val optimizedResult = AndroidSafLocalLibrary(
            backend = createBenchmarkBackend(false, optimizedCoverCalls, optimizedCoverBytes),
            metadataConcurrency = 4,
        ).scanTree(treeUriString)
        val optimizedMs = (System.nanoTime() - optimizedStartNs) / 1_000_000.0

        val speedup = baselineMs / optimizedMs.coerceAtLeast(1.0)
        val summary = String.format(
            Locale.US,
            "[SAF Benchmark] tracks=%d ipcDelay=%dms | baseline=%.1fms (calls=%d, bytes=%d) | optimized=%.1fms (calls=%d, bytes=%d) | speedup=%.2fx",
            trackCount,
            simulatedIpcDelayMs,
            baselineMs,
            baselineCoverCalls.get(),
            baselineCoverBytes.get(),
            optimizedMs,
            optimizedCoverCalls.get(),
            optimizedCoverBytes.get(),
            speedup,
        )
        println(summary)

        assertEquals(trackCount, baselineResult.audioTracks.size)
        assertEquals(trackCount, optimizedResult.audioTracks.size)
        assertEquals(
            baselineResult.audioTracks.map { it.relativePath to it.title },
            optimizedResult.audioTracks.map { it.relativePath to it.title },
        )
        assertEquals(trackCount, baselineCoverCalls.get())
        assertEquals(trackCount.toLong() * simulatedCoverBytes, baselineCoverBytes.get())
        assertEquals(0, optimizedCoverCalls.get())
        assertEquals(0L, optimizedCoverBytes.get())
        assertTrue("Expected >= 2.5x speedup ($summary)", speedup >= 2.5)
    }
}
