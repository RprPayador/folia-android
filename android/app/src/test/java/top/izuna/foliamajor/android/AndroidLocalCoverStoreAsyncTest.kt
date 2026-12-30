package top.izuna.foliamajor.android

import org.junit.After
import org.junit.Assert.assertArrayEquals
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Test
import top.izuna.foliamajor.android.local.AndroidLocalCoverStore
import top.izuna.foliamajor.android.local.LocalCoverThumbnailResult
import java.io.File
import java.nio.charset.StandardCharsets
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

// AndroidLocalCoverStore 异步缩略图队列有界丢弃、过期写回防护与低优先级后台线程关闭契约单元测试。

class AndroidLocalCoverStoreAsyncTest {

    private lateinit var tempDir: File
    private val validAssetIdA = "sha256:${"a".repeat(64)}"
    private val validAssetIdB = "sha256:${"b".repeat(64)}"
    private val sampleBytes = "fake-png-binary-payload".toByteArray(StandardCharsets.UTF_8)

    @Before
    fun setUp() {
        tempDir = File(System.getProperty("java.io.tmpdir"), "folia-cover-store-async-test-${UUID.randomUUID()}")
        tempDir.mkdirs()
    }

    @After
    fun tearDown() {
        tempDir.deleteRecursively()
    }

    @Test
    fun boundedQueueDropsExcessWarmupWithoutBlockingOrThrowing() {
        val enteredWorkers = CountDownLatch(2)
        val releaseWorkers = CountDownLatch(1)
        AndroidLocalCoverStore(
            rootDir = tempDir,
            thumbnailQueueCapacity = 2,
            thumbnailGenerator = { _, _ ->
                enteredWorkers.countDown()
                releaseWorkers.await(5, TimeUnit.SECONDS)
                LocalCoverThumbnailResult("webp-ok".toByteArray(StandardCharsets.UTF_8), "image/webp")
            },
        ).use { store ->
            val digests = (0 until 10).map { it.toString(16).padStart(64, '0') }
            for (digest in digests) {
                store.write("sha256:$digest", sampleBytes, "image/jpeg")
            }

            try {
                // First 2 occupy both worker threads; next 2 fill the bounded queue; remaining 6 must drop safely.
                for (digest in digests.take(2)) {
                    val resp = store.handleRequest("/__folia_cover/sha256%3A$digest", "GET", "size=512", null)
                    assertEquals(200, resp.statusCode)
                    assertEquals("no-store", resp.headers["Cache-Control"])
                    resp.stream?.close()
                }
                assertTrue("Expected 2 worker threads to become busy", enteredWorkers.await(5, TimeUnit.SECONDS))

                for (digest in digests.drop(2)) {
                    val resp = store.handleRequest("/__folia_cover/sha256%3A$digest", "GET", "size=512", null)
                    assertEquals(200, resp.statusCode)
                    assertEquals("image/jpeg", resp.mimeType)
                    assertEquals("no-store", resp.headers["Cache-Control"])
                    assertArrayEquals(sampleBytes, resp.stream?.use { it.readBytes() })
                }
            } finally {
                releaseWorkers.countDown()
            }
            assertTrue("Expected queued tasks to drain cleanly", store.awaitPendingThumbnails(5_000L))
        }
    }

    @Test
    fun inFlightThumbnailDoesNotWriteStaleFileAfterOverwriteRemoveOrClear() {
        val digestA = "a".repeat(64)
        val digestB = "b".repeat(64)

        // Case 1: write overwrite invalidates in-flight thumbnail
        val overwriteEntered = CountDownLatch(1)
        val overwriteRelease = CountDownLatch(1)
        AndroidLocalCoverStore(
            rootDir = tempDir,
            thumbnailGenerator = { _, _ ->
                overwriteEntered.countDown()
                overwriteRelease.await(5, TimeUnit.SECONDS)
                LocalCoverThumbnailResult("stale-v1-thumb".toByteArray(StandardCharsets.UTF_8), "image/webp")
            },
        ).use { store ->
            store.write(validAssetIdA, sampleBytes, "image/jpeg")
            store.handleRequest("/__folia_cover/sha256%3A$digestA", "GET", "size=512", null).stream?.close()
            assertTrue(overwriteEntered.await(5, TimeUnit.SECONDS))

            store.write(validAssetIdA, "new-v2-original".toByteArray(StandardCharsets.UTF_8), "image/png")
            overwriteRelease.countDown()
            assertTrue(store.awaitPendingThumbnails(5_000L))
            assertFalse("Stale thumbnail must not be written after overwrite", File(tempDir, "$digestA.bin.512.webp").exists())
        }

        // Case 2: remove & removeMany invalidate in-flight thumbnail
        val removeEntered = CountDownLatch(1)
        val removeRelease = CountDownLatch(1)
        AndroidLocalCoverStore(
            rootDir = tempDir,
            thumbnailGenerator = { _, _ ->
                removeEntered.countDown()
                removeRelease.await(5, TimeUnit.SECONDS)
                LocalCoverThumbnailResult("stale-removed-thumb".toByteArray(StandardCharsets.UTF_8), "image/webp")
            },
        ).use { store ->
            store.write(validAssetIdB, sampleBytes, "image/jpeg")
            store.handleRequest("/__folia_cover/sha256%3A$digestB", "GET", "size=512", null).stream?.close()
            assertTrue(removeEntered.await(5, TimeUnit.SECONDS))

            assertEquals(1, store.removeMany(listOf(validAssetIdB)))
            removeRelease.countDown()
            assertTrue(store.awaitPendingThumbnails(5_000L))
            assertFalse("Stale thumbnail must not be written after remove", File(tempDir, "$digestB.bin.512.webp").exists())
        }

        // Case 3: clear invalidates in-flight thumbnail
        val clearEntered = CountDownLatch(1)
        val clearRelease = CountDownLatch(1)
        AndroidLocalCoverStore(
            rootDir = tempDir,
            thumbnailGenerator = { _, _ ->
                clearEntered.countDown()
                clearRelease.await(5, TimeUnit.SECONDS)
                LocalCoverThumbnailResult("stale-cleared-thumb".toByteArray(StandardCharsets.UTF_8), "image/webp")
            },
        ).use { store ->
            store.write(validAssetIdA, sampleBytes, "image/jpeg")
            store.handleRequest("/__folia_cover/sha256%3A$digestA", "GET", "size=512", null).stream?.close()
            assertTrue(clearEntered.await(5, TimeUnit.SECONDS))

            assertTrue(store.clear())
            clearRelease.countDown()
            assertTrue(store.awaitPendingThumbnails(5_000L))
            assertFalse("Stale thumbnail must not be written after clear", File(tempDir, "$digestA.bin.512.webp").exists())
        }
    }

    @Test
    fun backgroundThumbnailWorkersAreDaemonLowPriorityAndCloseable() {
        val workerName = AtomicReference<String>()
        val workerDaemon = AtomicReference<Boolean>()
        val workerPriority = AtomicReference<Int>()
        val calls = AtomicInteger(0)

        val store = AndroidLocalCoverStore(
            rootDir = tempDir,
            thumbnailGenerator = { _, _ ->
                val current = Thread.currentThread()
                workerName.set(current.name)
                workerDaemon.set(current.isDaemon)
                workerPriority.set(current.priority)
                calls.incrementAndGet()
                LocalCoverThumbnailResult("worker-webp".toByteArray(StandardCharsets.UTF_8), "image/webp")
            },
        )
        store.write(validAssetIdA, sampleBytes, "image/jpeg")
        store.write(validAssetIdB, sampleBytes, "image/jpeg")

        store.handleRequest("/__folia_cover/sha256%3A${"a".repeat(64)}", "GET", "size=512", null).stream?.close()
        assertTrue(store.awaitPendingThumbnails(5_000L))
        assertTrue(
            "Expected thumbnail worker name prefix, got ${workerName.get()}",
            workerName.get()?.startsWith("folia-local-cover-thumb-") == true,
        )
        assertEquals(true, workerDaemon.get())
        assertTrue("Expected lower thread priority, got ${workerPriority.get()}", (workerPriority.get() ?: Int.MAX_VALUE) < Thread.NORM_PRIORITY)
        assertEquals(1, calls.get())

        // After close(), requests still safely fall back to original without scheduling new background jobs.
        store.close()
        val afterClose = store.handleRequest("/__folia_cover/sha256%3A${"b".repeat(64)}", "GET", "size=512", null)
        assertEquals(200, afterClose.statusCode)
        assertEquals("image/jpeg", afterClose.mimeType)
        assertEquals("no-store", afterClose.headers["Cache-Control"])
        assertArrayEquals(sampleBytes, afterClose.stream?.use { it.readBytes() })
        assertEquals(1, calls.get())
    }
}
