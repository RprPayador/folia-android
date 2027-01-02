package top.izuna.foliamajor.android.media

import android.app.Notification
import android.app.PendingIntent
import android.net.TestUri
import android.net.Uri
import android.support.v4.media.MediaMetadataCompat
import android.support.v4.media.session.MediaSessionCompat
import android.support.v4.media.session.PlaybackStateCompat
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.nio.file.Files
import java.util.Base64
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Future
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

// 媒体心跳全链路主线程卸载与状态变化短路架构的单元测试，覆盖稳态零 I/O 与零 Binder IPC、后台串行合并与代际去重、
// MediaArtworkCache 命中跳过 LRU 扫描与 touch 节流、RecentPlaybackStore 位置写入节流、MediaBrowserTreeBuilder 签名/授权缓存与服务销毁收尾。

class MediaHeartbeatOffloadTest {

    private class CountingRecentStorage(
        initialRaw: String? = null,
    ) : RecentPlaybackStorage {
        private var raw: String? = initialRaw
        val readCount = AtomicInteger(0)
        val readThreadNames = CopyOnWriteArrayList<String>()
        val writeCount = AtomicInteger(0)
        val writeThreadNames = CopyOnWriteArrayList<String>()
        var onReadHook: (() -> Unit)? = null

        override fun read(): String? {
            readCount.incrementAndGet()
            readThreadNames.add(Thread.currentThread().name)
            onReadHook?.invoke()
            return raw
        }

        override fun write(rawJson: String) {
            writeCount.incrementAndGet()
            writeThreadNames.add(Thread.currentThread().name)
            raw = rawJson
        }

        override fun clear() {
            raw = null
        }
    }

    private class AsyncHarnessMediaPlaybackService(
        private val mainTestThread: Thread = Thread.currentThread(),
    ) : MediaPlaybackService() {
        @Volatile
        var elapsedRealtimeMs: Long = 10_000L

        @Volatile
        var wallTimeMs: Long = 100_000L

        var testRecentStore: RecentPlaybackStore? = null
        var testArtworkCache: MediaArtworkCache? = null
        var artworkContentUriResolver: ((File) -> Uri?)? = null
        var platformSignatureResolver: ((String) -> Boolean)? = null
        var onBackgroundUriResolveHook: ((File) -> Unit)? = null
        var stateSyncSubmitter: ((Runnable) -> Future<*>?)? = null

        val platformSignatureChecks = CopyOnWriteArrayList<String>()
        val platformSignatureThreads = CopyOnWriteArrayList<String>()
        val grantedUris = CopyOnWriteArrayList<Pair<String, Uri>>()
        val grantedUriThreads = CopyOnWriteArrayList<String>()
        val uriResolveThreads = CopyOnWriteArrayList<String>()
        val publishedQueues = CopyOnWriteArrayList<List<MediaSessionCompat.QueueItem>>()
        val publishedMetadata = CopyOnWriteArrayList<MediaMetadataCompat>()
        val playbackStates = CopyOnWriteArrayList<PlaybackStateCompat>()
        val notifiedBrowseParentIds = CopyOnWriteArrayList<String>()
        val postedMainRunnables = ConcurrentLinkedQueue<Runnable>()
        val mainCommitCount = AtomicInteger(0)

        override fun isOnMainThread(): Boolean = Thread.currentThread() === mainTestThread
        override fun currentElapsedRealtimeMs(): Long = elapsedRealtimeMs
        override fun currentWallTimeMs(): Long = wallTimeMs
        override fun hasPlatformSignatureForBrowser(clientPackageName: String): Boolean {
            platformSignatureChecks.add(clientPackageName)
            platformSignatureThreads.add(Thread.currentThread().name)
            return platformSignatureResolver?.invoke(clientPackageName) ?: false
        }

        override fun postToMain(runnable: Runnable) {
            postedMainRunnables.add(runnable)
        }

        override fun postDelayedOnMain(runnable: Runnable, delayMs: Long) {}
        override fun removeMainCallback(runnable: Runnable) {}
        override fun clearMainCallbacks() {
            postedMainRunnables.clear()
        }

        override fun registerNoisyReceiver() {}
        override fun unregisterNoisyReceiver() {}
        override fun acquireLocks() {}
        override fun releaseLocks() {}
        override fun onCancelArtworkRequests(scopeTag: Any) {}
        override fun recentPlaybackStore(): RecentPlaybackStore? = testRecentStore
        override fun mediaArtworkCache(): MediaArtworkCache? = testArtworkCache
        override fun resolveArtworkContentUri(file: File): Uri? {
            uriResolveThreads.add(Thread.currentThread().name)
            onBackgroundUriResolveHook?.invoke(file)
            return artworkContentUriResolver?.invoke(file)
        }

        override fun grantArtworkUriReadPermission(clientPackageName: String, uri: Uri) {
            grantedUris.add(clientPackageName to uri)
            grantedUriThreads.add(Thread.currentThread().name)
        }

        override fun performLaunchHostForResume(mediaId: String?): Boolean = true
        override fun createBalResumePendingIntent(mediaId: String?): PendingIntent? = null
        override fun buildBalResumeFallbackNotification(
            pending: PendingResumeCommand,
            resumePendingIntent: PendingIntent?,
        ): Notification = Notification()

        override fun performBuildNotification(): Notification = Notification()
        override fun performStartForeground(notification: Notification) {}
        override fun performStopForeground() {}
        override fun performDetachForeground() {}
        override fun performNotify(notification: Notification) {}
        override fun performCancelNotification() {}
        override fun performStopSelf() {}
        override fun performSetMetadata(metadata: MediaMetadataCompat) {
            publishedMetadata.add(metadata)
            mainCommitCount.incrementAndGet()
        }

        override fun performSetPlaybackState(state: PlaybackStateCompat) {
            playbackStates.add(state)
        }

        override fun performSetMediaSessionActive(active: Boolean) {}
        override fun performSetQueue(queue: List<MediaSessionCompat.QueueItem>) {
            publishedQueues.add(queue)
            mainCommitCount.incrementAndGet()
        }

        override fun performSetQueueTitle(title: CharSequence) {}

        override fun performNotifyChildrenChanged(parentId: String) {
            notifiedBrowseParentIds.add(parentId)
        }

        override fun submitStateSyncTask(task: Runnable): Future<*>? =
            stateSyncSubmitter?.invoke(task) ?: super.submitStateSyncTask(task)

        fun flushStateSyncBarrier(timeoutMs: Long = 5_000L) {
            val latch = CountDownLatch(1)
            submitStateSyncTask(Runnable { latch.countDown() })
            assertTrue("Timed out waiting for stateSyncExecutor", latch.await(timeoutMs, TimeUnit.MILLISECONDS))
        }

        fun drainMainRunnables() {
            while (true) {
                val next = postedMainRunnables.poll() ?: break
                next.run()
            }
        }
    }

    private fun makeInlineJpegDataUrl(seed: Byte): String {
        val bytes = ByteArray(24) { idx -> (seed + idx).toByte() }
        val b64 = Base64.getEncoder().encodeToString(bytes)
        return "data:image/jpeg;base64,$b64"
    }

    @Test
    fun steadyStateTenSecondHeartbeatsAvoidDiskCacheAndBinderIpc() {
        val tempDir = Files.createTempDirectory("heartbeat_steady_state").toFile()
        val service = AsyncHarnessMediaPlaybackService()
        try {
            var nowWall = 200_000L
            val cache = MediaArtworkCache(
                rootCacheDir = tempDir,
                touchThrottleMs = 60_000L,
                nowWallMs = { nowWall },
            )
            val inlinePersisterCalls = AtomicInteger(0)
            val storage = CountingRecentStorage()
            val store = RecentPlaybackStore(
                storage = storage,
                inlineCoverPersister = { dataUrl ->
                    inlinePersisterCalls.incrementAndGet()
                    cache.storeInlineDataUrl(dataUrl)
                },
                positionPersistThrottleMs = 30_000L,
            )

            service.testArtworkCache = cache
            service.testRecentStore = store
            service.wallTimeMs = nowWall
            service.platformSignatureResolver = { it == "com.android.systemui" }
            service.artworkContentUriResolver = { file -> TestUri("content://top.izuna.foliamajor.android.mediaartwork/${file.name}") }

            val coverDataUrl = makeInlineJpegDataUrl(11)
            val initialQueue = listOf(
                RecentPlaybackTrack(
                    mediaId = "track-1",
                    title = "Track One",
                    artist = "Artist A",
                    album = "Album A",
                    coverUrl = coverDataUrl,
                    durationMs = 240_000L,
                ),
                RecentPlaybackTrack(
                    mediaId = "track-2",
                    title = "Track Two",
                    artist = "Artist B",
                    album = "Album B",
                    coverUrl = "https://p1.music.126.net/track2.jpg",
                    durationMs = 200_000L,
                ),
            )

            // Initial structural sync persists inline cover, resolves URI, and grants permissions in background.
            service.applyStateUpdate(
                MediaPlaybackStateSnapshot(
                    title = "Track One",
                    artist = "Artist A",
                    album = "Album A",
                    coverUrl = coverDataUrl,
                    coverProvided = true,
                    isPlaying = true,
                    durationMs = 240_000L,
                    positionMs = 1_000L,
                    mediaId = "track-1",
                    queue = initialQueue,
                    queueProvided = true,
                ),
            )
            service.flushStateSyncBarrier()
            service.drainMainRunnables()

            assertTrue("Initial structural sync should persist inline cover", inlinePersisterCalls.get() > 0)
            assertTrue("Initial structural sync should check signatures", service.platformSignatureChecks.isNotEmpty())
            assertTrue("Initial structural sync should grant artwork URIs", service.grantedUris.isNotEmpty())

            // Reset counters before steady-state 10s heartbeats.
            service.platformSignatureChecks.clear()
            service.grantedUris.clear()
            inlinePersisterCalls.set(0)
            val baselineLruScans = cache.lruEvictionScanCount.get()
            val baselineTouchCount = cache.lastModifiedTouchCount.get()
            val baselineStorageWrites = storage.writeCount.get()

            // Simulate 5 consecutive 10-second heartbeats:
            // - First 3 with omitted coverUrl/queue (frontend steady-state optimization)
            // - Next 2 with repeated full payload (backward-compatible callers)
            for (step in 1..5) {
                nowWall += 10_000L
                service.wallTimeMs = nowWall
                service.elapsedRealtimeMs += 10_000L
                val omitHeavyFields = step <= 3
                service.applyStateUpdate(
                    MediaPlaybackStateSnapshot(
                        title = "Track One",
                        artist = "Artist A",
                        album = "Album A",
                        coverUrl = if (omitHeavyFields) "" else coverDataUrl,
                        coverProvided = !omitHeavyFields,
                        isPlaying = true,
                        durationMs = 240_000L,
                        positionMs = 1_000L + step * 10_000L,
                        mediaId = "track-1",
                        queue = if (omitHeavyFields) emptyList() else initialQueue,
                        queueProvided = !omitHeavyFields,
                    ),
                )
            }
            service.flushStateSyncBarrier()
            service.drainMainRunnables()

            assertEquals("Steady-state heartbeats must invoke 0 checkSignatures()", 0, service.platformSignatureChecks.size)
            assertEquals("Steady-state heartbeats must invoke 0 grantUriPermission()", 0, service.grantedUris.size)
            assertEquals("Steady-state heartbeats must invoke 0 storeInlineDataUrl()", 0, inlinePersisterCalls.get())
            assertEquals("Steady-state heartbeats must trigger 0 LRU scans", baselineLruScans, cache.lruEvictionScanCount.get())
            assertEquals("Steady-state heartbeats must trigger 0 cache touches", baselineTouchCount, cache.lastModifiedTouchCount.get())
            assertTrue("Throttled position persistence should write at most once per 30s window", (storage.writeCount.get() - baselineStorageWrites) <= 2)
            assertEquals(51_000L, service.playbackStates.last().position)
            assertEquals(51_000L, store.load()?.recentTrack?.positionMs)
        } finally {
            service.onDestroy()
            tempDir.deleteRecursively()
        }
    }

    @Test
    fun structuralSyncRunsOnBackgroundExecutorAndCoalescesStaleSnapshots() {
        val tempDir = Files.createTempDirectory("heartbeat_bg_coalesce").toFile()
        val service = AsyncHarnessMediaPlaybackService()
        try {
            val cache = MediaArtworkCache(tempDir)
            val inlinePersisterThreads = CopyOnWriteArrayList<String>()
            val storage = CountingRecentStorage()
            val store = RecentPlaybackStore(
                storage = storage,
                inlineCoverPersister = { dataUrl ->
                    inlinePersisterThreads.add(Thread.currentThread().name)
                    cache.storeInlineDataUrl(dataUrl)
                },
            )
            service.testArtworkCache = cache
            service.testRecentStore = store
            service.platformSignatureResolver = { it == "com.android.systemui" }
            service.artworkContentUriResolver = { file -> TestUri("content://top.izuna.foliamajor.android.mediaartwork/${file.name}") }

            val trackAStarted = CountDownLatch(1)
            val releaseTrackA = CountDownLatch(1)
            val blockOnce = AtomicInteger(0)
            service.onBackgroundUriResolveHook = {
                if (blockOnce.compareAndSet(0, 1)) {
                    trackAStarted.countDown()
                    releaseTrackA.await(5, TimeUnit.SECONDS)
                }
            }

            val coverA = makeInlineJpegDataUrl(1)
            val coverB = makeInlineJpegDataUrl(2)
            val coverC = makeInlineJpegDataUrl(3)

            // Push track A: starts executing on background executor and pauses inside resolveArtworkContentUri.
            service.applyStateUpdate(
                MediaPlaybackStateSnapshot(
                    title = "Track A",
                    artist = "Artist A",
                    album = "Album A",
                    coverUrl = coverA,
                    coverProvided = true,
                    isPlaying = true,
                    durationMs = 180_000L,
                    positionMs = 0L,
                    mediaId = "track-a",
                    queue = listOf(RecentPlaybackTrack("track-a", "Track A", "Artist A", "Album A", coverA, 180_000L)),
                    queueProvided = true,
                ),
            )
            assertTrue("Track A background sync should start", trackAStarted.await(5, TimeUnit.SECONDS))

            // While track A is in flight, rapidly push track B and track C on the main thread.
            service.applyStateUpdate(
                MediaPlaybackStateSnapshot(
                    title = "Track B",
                    artist = "Artist B",
                    album = "Album B",
                    coverUrl = coverB,
                    coverProvided = true,
                    isPlaying = true,
                    durationMs = 190_000L,
                    positionMs = 0L,
                    mediaId = "track-b",
                    queue = listOf(RecentPlaybackTrack("track-b", "Track B", "Artist B", "Album B", coverB, 190_000L)),
                    queueProvided = true,
                ),
            )
            service.applyStateUpdate(
                MediaPlaybackStateSnapshot(
                    title = "Track C",
                    artist = "Artist C",
                    album = "Album C",
                    coverUrl = coverC,
                    coverProvided = true,
                    isPlaying = true,
                    durationMs = 210_000L,
                    positionMs = 0L,
                    mediaId = "track-c",
                    queue = listOf(RecentPlaybackTrack("track-c", "Track C", "Artist C", "Album C", coverC, 210_000L)),
                    queueProvided = true,
                ),
            )

            // Unblock track A and wait for coalesced background drain to finish.
            releaseTrackA.countDown()
            service.flushStateSyncBarrier()
            service.drainMainRunnables()

            val mainThreadName = Thread.currentThread().name
            assertTrue("Inline cover persistence must run off main thread", inlinePersisterThreads.isNotEmpty())
            assertTrue(inlinePersisterThreads.all { it != mainThreadName && it.startsWith("folia-media-state-sync-") })
            assertTrue("URI resolution must run off main thread", service.uriResolveThreads.isNotEmpty())
            assertTrue(service.uriResolveThreads.all { it != mainThreadName && it.startsWith("folia-media-state-sync-") })
            assertTrue("Permission grants must run off main thread", service.grantedUriThreads.isNotEmpty())
            assertTrue(service.grantedUriThreads.all { it != mainThreadName && it.startsWith("folia-media-state-sync-") })
            assertTrue("Signature checks must run off main thread", service.platformSignatureThreads.isNotEmpty())
            assertTrue(service.platformSignatureThreads.all { it != mainThreadName && it.startsWith("folia-media-state-sync-") })
            assertTrue("RecentPlaybackStore writes must run off main thread", storage.writeThreadNames.isNotEmpty())
            assertTrue(storage.writeThreadNames.all { it != mainThreadName && it.startsWith("folia-media-state-sync-") })

            // Only latest generation (Track C) queue & metadata should be committed (stale Track A/B dropped).
            assertTrue("Final queue should be published", service.publishedQueues.isNotEmpty())
            val finalQueue = service.publishedQueues.last()
            assertEquals(1, finalQueue.size)
            assertEquals("track-c", finalQueue[0].description.mediaId)
            assertEquals("Track C", finalQueue[0].description.title.toString())
            // Track A must never have published its stale queue onto main thread after generation moved to C.
            assertFalse(
                "Stale Track A queue must not be committed after Track C superseded it",
                service.publishedQueues.any { q -> q.any { it.description.mediaId == "track-a" } },
            )
            assertFalse(
                "Coalesced Track B queue must not be committed",
                service.publishedQueues.any { q -> q.any { it.description.mediaId == "track-b" } },
            )
        } finally {
            service.onDestroy()
            tempDir.deleteRecursively()
        }
    }

    @Test
    fun mediaArtworkCacheHitSkipsLruScanAndThrottlesTouchWhileNewWritesEvict() {
        val tempDir = Files.createTempDirectory("artwork_cache_lru_test").toFile()
        try {
            var nowWall = 500_000L
            val cache = MediaArtworkCache(
                rootCacheDir = tempDir,
                maxTotalBytes = 1024L,
                maxEntries = 2,
                touchThrottleMs = 60_000L,
                nowWallMs = { nowWall },
            )

            val dataUrl1 = makeInlineJpegDataUrl(1)
            val key1 = cache.storeInlineDataUrl(dataUrl1)
            assertNotNull(key1)
            assertEquals(1, cache.lruEvictionScanCount.get())
            assertEquals(1, cache.lastModifiedTouchCount.get())

            // Repeated store & resolve hits within 60s throttle window must skip LRU scan and setLastModified().
            nowWall += 10_000L
            assertEquals(key1, cache.storeInlineDataUrl(dataUrl1))
            assertNotNull(cache.resolveCachedFile(key1))
            assertEquals(1, cache.lruEvictionScanCount.get())
            assertEquals(1, cache.lastModifiedTouchCount.get())

            // Advancing past 60s throttle window allows touch once, still without LRU directory scan.
            nowWall += 61_000L
            assertNotNull(cache.resolveCachedFile(key1))
            assertEquals(1, cache.lruEvictionScanCount.get())
            assertEquals(2, cache.lastModifiedTouchCount.get())

            // Adding new entries past maxEntries = 2 triggers LRU eviction and keeps count <= 2.
            nowWall += 5_000L
            val key2 = cache.storeInlineDataUrl(makeInlineJpegDataUrl(2))
            assertNotNull(key2)
            assertEquals(2, cache.lruEvictionScanCount.get())

            nowWall += 5_000L
            val key3 = cache.storeInlineDataUrl(makeInlineJpegDataUrl(3))
            assertNotNull(key3)
            assertEquals(3, cache.lruEvictionScanCount.get())

            val remaining = cache.artworkDir.listFiles()?.filter { it.isFile && !it.name.startsWith(".tmp_") }.orEmpty()
            assertEquals("LRU eviction must enforce maxEntries = 2", 2, remaining.size)
            assertNull("Oldest entry (key1) should be evicted", cache.resolveCachedFile(key1))
            assertNotNull(cache.resolveCachedFile(key2))
            assertNotNull(cache.resolveCachedFile(key3))
        } finally {
            tempDir.deleteRecursively()
        }
    }

    @Test
    fun recentPlaybackStoreThrottlesPositionOnlyWritesAndSkipsInlinePersistence() {
        val storage = CountingRecentStorage()
        val inlinePersisterCalls = AtomicInteger(0)
        val store = RecentPlaybackStore(
            storage = storage,
            inlineCoverPersister = { dataUrl ->
                inlinePersisterCalls.incrementAndGet()
                MediaArtworkCache.buildInlineCacheKeyFromDataUrl(dataUrl)
            },
            positionPersistThrottleMs = 30_000L,
        )

        val cover = makeInlineJpegDataUrl(7)
        val queue = listOf(RecentPlaybackTrack("t1", "Song", "Artist", "Album", cover, 200_000L))
        val initial = MediaPlaybackStateSnapshot(
            title = "Song",
            artist = "Artist",
            album = "Album",
            coverUrl = cover,
            coverProvided = true,
            isPlaying = true,
            durationMs = 200_000L,
            positionMs = 0L,
            mediaId = "t1",
            queue = queue,
            queueProvided = true,
        )

        store.recordState(initial, nowWallMs = 100_000L)
        assertEquals(1, storage.writeCount.get())
        assertTrue(inlinePersisterCalls.get() > 0)
        val persistedCallsAfterInitial = inlinePersisterCalls.get()

        // Position-only updates within 30s window update memory cache without inline persistence or disk write.
        store.recordState(initial.copy(positionMs = 10_000L), nowWallMs = 110_000L)
        store.recordState(initial.copy(positionMs = 20_000L), nowWallMs = 120_000L)
        store.recordPositionUpdate("t1", 25_000L, nowWallMs = 125_000L)
        assertEquals(persistedCallsAfterInitial, inlinePersisterCalls.get())
        assertEquals(1, storage.writeCount.get())
        assertEquals(25_000L, store.load()?.recentTrack?.positionMs)

        // Once 30s window elapses, position update persists to storage without invoking inlineCoverPersister.
        store.recordPositionUpdate("t1", 31_000L, nowWallMs = 131_000L)
        assertEquals(persistedCallsAfterInitial, inlinePersisterCalls.get())
        assertEquals(2, storage.writeCount.get())
        assertEquals(31_000L, store.load()?.recentTrack?.positionMs)
    }

    @Test
    fun mediaBrowserTreeBuilderCachesSignaturesAndGrantsAndShortCircuitsByRawSignature() {
        val tempDir = Files.createTempDirectory("browser_tree_cache_test").toFile()
        try {
            val cache = MediaArtworkCache(tempDir)
            val coverUrl = "https://p1.music.126.net/cached_cover.jpg"
            val cachedFile = cache.storeRemoteArtwork(coverUrl, byteArrayOf(1, 2, 3, 4), "image/jpeg")
            assertNotNull(cachedFile)

            val signatureChecks = AtomicInteger(0)
            val uriResolves = AtomicInteger(0)
            val grantCalls = CopyOnWriteArrayList<Pair<String, Uri>>()

            val builder = MediaBrowserTreeBuilder(
                ownPackageName = { "top.izuna.foliamajor.android" },
                ownUid = { 10050 },
                hasPlatformSignature = { pkg ->
                    signatureChecks.incrementAndGet()
                    pkg == "com.android.systemui"
                },
                recentPlaybackStore = { null },
                mediaArtworkCache = { cache },
                resolveArtworkContentUri = { file ->
                    uriResolves.incrementAndGet()
                    TestUri("content://top.izuna.foliamajor.android.mediaartwork/${file.name}")
                },
                grantArtworkUriReadPermission = { pkg, uri ->
                    grantCalls.add(pkg to uri)
                },
                resolveActionLabel = { _, fallback -> fallback },
                resolveQuantityLabel = { _, _, fallback -> fallback },
            )

            val tracks = listOf(
                RecentPlaybackTrack(
                    mediaId = "t1",
                    title = "Song 1",
                    artist = "Artist 1",
                    album = "Album 1",
                    coverUrl = coverUrl,
                    durationMs = 180_000L,
                ),
            )

            // First build resolves URI, checks signatures once per trusted package, and grants permissions.
            val firstQueue = builder.buildSessionQueueIfChanged(tracks)
            assertNotNull(firstQueue)
            assertTrue(signatureChecks.get() > 0)
            assertEquals(1, uriResolves.get())
            assertTrue(grantCalls.isNotEmpty())

            // Second build with identical tracks short-circuits by rawSignature before any cache/URI/IPC work.
            signatureChecks.set(0)
            uriResolves.set(0)
            grantCalls.clear()
            assertNull(builder.buildSessionQueueIfChanged(tracks))
            assertEquals(0, signatureChecks.get())
            assertEquals(0, uriResolves.get())
            assertEquals(0, grantCalls.size)

            // Forced rebuild still reuses cached platform signatures and granted (package, uri) pairs.
            val forcedQueue = builder.buildSessionQueueIfChanged(tracks, force = true)
            assertNotNull(forcedQueue)
            assertEquals(0, signatureChecks.get())
            assertEquals(0, grantCalls.size)

            // Reconnecting browse client via onGetRoot still receives forced URI re-grant.
            builder.regrantPublishedArtworkUrisToPackage("com.google.android.projection.gearhead")
            assertEquals(1, grantCalls.size)
            assertEquals("com.google.android.projection.gearhead", grantCalls[0].first)
        } finally {
            tempDir.deleteRecursively()
        }
    }

    @Test
    fun serviceDestroyShutsDownStateSyncExecutorAndDropsInFlightMainCommits() {
        assertFalse("MANAGES_NATIVE_AUDIO_FOCUS must remain false", MediaPlaybackService.MANAGES_NATIVE_AUDIO_FOCUS)

        val tempDir = Files.createTempDirectory("heartbeat_destroy_test").toFile()
        val service = AsyncHarnessMediaPlaybackService()
        try {
            val cache = MediaArtworkCache(tempDir)
            val storage = CountingRecentStorage()
            val store = RecentPlaybackStore(storage = storage, inlineCoverPersister = { cache.storeInlineDataUrl(it) })
            service.testArtworkCache = cache
            service.testRecentStore = store
            service.artworkContentUriResolver = { file -> TestUri("content://top.izuna.foliamajor.android.mediaartwork/${file.name}") }

            val started = CountDownLatch(1)
            val release = CountDownLatch(1)
            service.onBackgroundUriResolveHook = {
                started.countDown()
                release.await(5, TimeUnit.SECONDS)
            }

            val cover = makeInlineJpegDataUrl(9)
            service.applyStateUpdate(
                MediaPlaybackStateSnapshot(
                    title = "Closing Track",
                    artist = "Artist",
                    album = "Album",
                    coverUrl = cover,
                    coverProvided = true,
                    isPlaying = true,
                    durationMs = 150_000L,
                    positionMs = 0L,
                    mediaId = "closing-track",
                    queue = listOf(RecentPlaybackTrack("closing-track", "Closing Track", "Artist", "Album", cover, 150_000L)),
                    queueProvided = true,
                ),
            )
            assertTrue("Background sync task should start", started.await(5, TimeUnit.SECONDS))

            // Destroy service while background sync is in flight.
            val metadataCountBeforeDestroy = service.publishedMetadata.size
            val queueCountBeforeDestroy = service.publishedQueues.size
            service.onDestroy()
            release.countDown()

            assertTrue("stateSyncExecutor must be shut down on onDestroy()", service.isStateSyncExecutorShutdownForTests())

            // Drain any queued main runnables and verify zero new commits reach the destroyed service.
            service.drainMainRunnables()
            assertEquals("Destroyed service must not receive metadata commits", metadataCountBeforeDestroy, service.publishedMetadata.size)
            assertEquals("Destroyed service must not receive queue commits", queueCountBeforeDestroy, service.publishedQueues.size)
        } finally {
            tempDir.deleteRecursively()
        }
    }

    private fun setupStartupRestoreService(
        tempDir: File,
        trackId: String,
        title: String,
        coverUrl: String,
        onReadHook: (() -> Unit)? = null,
    ): Pair<AsyncHarnessMediaPlaybackService, CountingRecentStorage> {
        val cache = MediaArtworkCache(tempDir)
        cache.storeRemoteArtwork(coverUrl, byteArrayOf(1, 2, 3, 4), "image/jpeg")
        val seedStorage = CountingRecentStorage()
        RecentPlaybackStore(storage = seedStorage).recordState(
            MediaPlaybackStateSnapshot(
                title = title,
                artist = "Persisted Artist",
                album = "Persisted Album",
                coverUrl = coverUrl,
                coverProvided = true,
                isPlaying = false,
                durationMs = 180_000L,
                positionMs = 12_000L,
                mediaId = trackId,
                queue = listOf(RecentPlaybackTrack(trackId, title, "Persisted Artist", "Persisted Album", coverUrl, 180_000L)),
                queueProvided = true,
            ),
            nowWallMs = 50_000L,
        )
        val storage = CountingRecentStorage(initialRaw = seedStorage.read()).apply { this.onReadHook = onReadHook }
        val service = AsyncHarnessMediaPlaybackService().apply {
            testArtworkCache = cache
            testRecentStore = RecentPlaybackStore(storage = storage)
            platformSignatureResolver = { it == "com.android.systemui" }
            artworkContentUriResolver = { file -> TestUri("content://top.izuna.foliamajor.android.mediaartwork/${file.name}") }
        }
        return service to storage
    }

    private fun livePlaybackSnapshot(mediaId: String, title: String, seed: Byte): MediaPlaybackStateSnapshot {
        val cover = makeInlineJpegDataUrl(seed)
        return MediaPlaybackStateSnapshot(
            title = title,
            artist = "Live Artist",
            album = "Live Album",
            coverUrl = cover,
            coverProvided = true,
            isPlaying = true,
            durationMs = 200_000L,
            positionMs = 5_000L,
            mediaId = mediaId,
            queue = listOf(RecentPlaybackTrack(mediaId, title, "Live Artist", "Live Album", cover, 200_000L)),
            queueProvided = true,
        )
    }

    @Test
    fun startupPersistenceRestoreOffloadsTokenWarmupStoreLoadAndQueueGrantsToBackground() {
        val tempDir = Files.createTempDirectory("startup_restore_offload").toFile()
        val bgGate = CountDownLatch(1)
        val (service, storage) = setupStartupRestoreService(
            tempDir,
            "persisted-1",
            "Persisted Song",
            "https://p1.music.126.net/p1.jpg",
            onReadHook = { bgGate.await(5, TimeUnit.SECONDS) },
        )
        val tokenReadThreads = CopyOnWriteArrayList<String>()
        val tokenStorage = object : InternalCommandTokenStorage {
            private var stored: String? = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
            override fun read(): String? {
                tokenReadThreads.add(Thread.currentThread().name)
                return stored
            }

            override fun write(token: String) {
                stored = token
            }
        }
        try {
            MediaPlaybackService.resetInternalCommandTokenCacheForTest(tokenStorage)
            val mainThreadName = Thread.currentThread().name
            service.scheduleStartupPersistenceRestore()

            assertFalse("Store read must not run on main thread", storage.readThreadNames.contains(mainThreadName))
            assertFalse("Token warm-up must not run on main thread", tokenReadThreads.contains(mainThreadName))
            assertEquals("Main thread must invoke 0 signature checks", 0, service.platformSignatureChecks.size)
            assertEquals("Main thread must invoke 0 grantUriPermission", 0, service.grantedUris.size)
            assertTrue("Queue must not be committed before main drain", service.publishedQueues.isEmpty())

            bgGate.countDown()
            service.flushStateSyncBarrier()
            assertTrue("Queue commit should wait for main thread callback", service.publishedQueues.isEmpty())
            service.drainMainRunnables()

            assertTrue(tokenReadThreads.isNotEmpty() && tokenReadThreads.all { it != mainThreadName && it.startsWith("folia-media-state-sync-") })
            assertEquals(1, storage.readCount.get())
            assertTrue(storage.readThreadNames.all { it != mainThreadName && it.startsWith("folia-media-state-sync-") })
            assertTrue(service.platformSignatureThreads.isNotEmpty() && service.platformSignatureThreads.all { it.startsWith("folia-media-state-sync-") })
            assertTrue(service.grantedUriThreads.isNotEmpty() && service.grantedUriThreads.all { it.startsWith("folia-media-state-sync-") })
            assertEquals("persisted-1", service.publishedQueues.single().single().description.mediaId)
            assertEquals(1, service.currentQueueItems.size)
            assertTrue(service.notifiedBrowseParentIds.contains(MediaBrowserAccessPolicy.MEDIA_NODE_QUEUE))
        } finally {
            MediaPlaybackService.resetInternalCommandTokenCacheForTest(null)
            service.onDestroy()
            tempDir.deleteRecursively()
        }
    }

    @Test
    fun startupPersistenceRestoreDiscardsStaleResultWhenLiveStateUpdateArrivesFirst() {
        val tempDir = Files.createTempDirectory("startup_restore_stale_gen").toFile()
        val restoreStarted = CountDownLatch(1)
        val releaseRestore = CountDownLatch(1)
        val (service, _) = setupStartupRestoreService(
            tempDir,
            "persisted-old",
            "Old Track",
            "https://p1.music.126.net/old.jpg",
            onReadHook = {
                restoreStarted.countDown()
                releaseRestore.await(5, TimeUnit.SECONDS)
            },
        )
        try {
            service.scheduleStartupPersistenceRestore()
            assertTrue("Startup restore should start in background", restoreStarted.await(5, TimeUnit.SECONDS))
            service.applyStateUpdate(livePlaybackSnapshot("live-1", "Live Track", 42))
            releaseRestore.countDown()
            service.flushStateSyncBarrier()
            service.drainMainRunnables()

            assertEquals("live-1", service.publishedQueues.last().single().description.mediaId)
            assertFalse(service.publishedQueues.any { q -> q.any { it.description.mediaId == "persisted-old" } })
        } finally {
            service.onDestroy()
            tempDir.deleteRecursively()
        }
    }

    @Test
    fun startupPersistenceRestoreDropsCommitWhenServiceDestroyedBeforeCompletion() {
        val tempDir = Files.createTempDirectory("startup_restore_destroy").toFile()
        val restoreStarted = CountDownLatch(1)
        val releaseRestore = CountDownLatch(1)
        val (service, _) = setupStartupRestoreService(
            tempDir,
            "persisted-closing",
            "Closing Track",
            "https://p1.music.126.net/closing.jpg",
            onReadHook = {
                restoreStarted.countDown()
                releaseRestore.await(5, TimeUnit.SECONDS)
            },
        )
        try {
            service.scheduleStartupPersistenceRestore()
            assertTrue("Startup restore should start in background", restoreStarted.await(5, TimeUnit.SECONDS))
            service.onDestroy()
            releaseRestore.countDown()
            service.drainMainRunnables()

            assertTrue(service.isStateSyncExecutorShutdownForTests())
            assertTrue(service.publishedQueues.isEmpty())
            assertTrue(service.notifiedBrowseParentIds.isEmpty())
        } finally {
            tempDir.deleteRecursively()
        }
    }

    @Test
    fun startupPersistenceRestoreDropsPostedMainCommitWhenLiveUpdateArrivesBeforeMainDrain() {
        val tempDir = Files.createTempDirectory("startup_restore_main_guard").toFile()
        val (service, _) = setupStartupRestoreService(tempDir, "persisted-posted", "Posted Track", "https://p1.music.126.net/posted.jpg")
        try {
            service.scheduleStartupPersistenceRestore()
            service.flushStateSyncBarrier()
            assertTrue("Startup restore should post a main commit runnable", service.postedMainRunnables.isNotEmpty())

            service.applyStateUpdate(livePlaybackSnapshot("live-2", "Live Track", 43))
            service.flushStateSyncBarrier()
            service.drainMainRunnables()

            assertEquals("live-2", service.publishedQueues.last().single().description.mediaId)
            assertFalse(service.publishedQueues.any { q -> q.any { it.description.mediaId == "persisted-posted" } })
        } finally {
            service.onDestroy()
            tempDir.deleteRecursively()
        }
    }

    @Test
    fun startupPersistenceRestoreHandlesRejectedExecutionWithoutCrashing() {
        val service = AsyncHarnessMediaPlaybackService()
        try {
            service.stateSyncSubmitter = { throw RejectedExecutionException("Executor shut down") }
            service.scheduleStartupPersistenceRestore()
            service.drainMainRunnables()
            assertTrue(service.publishedQueues.isEmpty())
            assertTrue(service.notifiedBrowseParentIds.isEmpty())
        } finally {
            service.onDestroy()
        }
    }
}
