package top.izuna.foliamajor.android.media

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.ConcurrentLinkedQueue
import java.util.concurrent.Future
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.atomic.AtomicInteger

// MediaStateSyncCoordinator 纯 JVM 单元测试：仅通过假端口对象验证请求合并、代际淘汰、线程池拒绝容错与销毁收尾。

class MediaStateSyncCoordinatorTest {

    private class InMemoryRecentStorage : RecentPlaybackStorage {
        private var raw: String? = null
        val writes = AtomicInteger(0)

        override fun read(): String? = raw

        override fun write(rawJson: String) {
            writes.incrementAndGet()
            raw = rawJson
        }

        override fun clear() {
            raw = null
        }
    }

    private class ManualSchedulerPort(
        var onMainThread: Boolean = false,
    ) : MediaPlaybackSchedulerClockPort {
        val bgTasks = ConcurrentLinkedQueue<Runnable>()
        val mainTasks = ConcurrentLinkedQueue<Runnable>()
        var rejectNextSubmit: Boolean = false

        override fun isOnMainThread(): Boolean = onMainThread

        override fun postToMain(runnable: Runnable) {
            mainTasks.add(runnable)
        }

        override fun postDelayedOnMain(runnable: Runnable, delayMs: Long) = Unit

        override fun removeMainCallback(runnable: Runnable) = Unit

        override fun currentElapsedRealtimeMs(): Long = 10_000L

        override fun currentWallTimeMs(): Long = 100_000L

        override fun currentSleepTimerWallTimeMs(): Long = 100_000L

        override fun submitStateSyncTask(task: Runnable): Future<*>? {
            if (rejectNextSubmit) {
                rejectNextSubmit = false
                throw RejectedExecutionException("executor saturated")
            }
            bgTasks.add(task)
            return null
        }

        fun drainBackground() {
            while (true) {
                val next = bgTasks.poll() ?: break
                next.run()
            }
        }

        fun drainMain() {
            while (true) {
                val next = mainTasks.poll() ?: break
                next.run()
            }
        }
    }

    private fun makeRequest(
        generation: Long,
        mediaId: String = "t1",
        title: String = "Song",
        coverUrl: String = "",
        coverProvided: Boolean = false,
        positionMs: Long = 0L,
        queue: List<RecentPlaybackTrack> = emptyList(),
        queueProvided: Boolean = false,
        trackChanged: Boolean = false,
        coverChanged: Boolean = false,
        queueInputChanged: Boolean = false,
        structuralChange: Boolean = false,
        forceMetadataSync: Boolean = false,
        nowWallMs: Long = 100_000L,
    ): StateSyncTaskRequest = StateSyncTaskRequest(
        generation = generation,
        snapshot = MediaPlaybackStateSnapshot(
            title = title,
            artist = "Artist",
            album = "Album",
            coverUrl = coverUrl,
            coverProvided = coverProvided,
            isPlaying = true,
            durationMs = 180_000L,
            positionMs = positionMs,
            mediaId = mediaId,
            queue = queue,
            queueProvided = queueProvided,
        ),
        mediaId = mediaId,
        title = title,
        artist = "Artist",
        album = "Album",
        coverUrl = coverUrl,
        durationMs = 180_000L,
        trackChanged = trackChanged,
        coverChanged = coverChanged,
        queueInputChanged = queueInputChanged,
        structuralChange = structuralChange,
        forceMetadataSync = forceMetadataSync,
        nowWallMs = nowWallMs,
    )

    @Test
    fun positionOnlyHeartbeatShortCircuitsQueueArtworkAndMainCommit() {
        val port = ManualSchedulerPort()
        val storage = InMemoryRecentStorage()
        val store = RecentPlaybackStore(storage = storage, positionPersistThrottleMs = 30_000L)
        val queueBuilds = AtomicInteger(0)
        val artworkResolves = AtomicInteger(0)
        val commits = mutableListOf<StateSyncMainCommit>()

        val coordinator = MediaStateSyncCoordinator(
            schedulerClock = port,
            isAlive = { true },
            recentPlaybackStore = { store },
            buildSessionQueueIfChanged = { _, _, _ ->
                queueBuilds.incrementAndGet()
                null
            },
            resolveCurrentTrackArtworkUri = { _, _, _, _, _, _ ->
                artworkResolves.incrementAndGet()
                ""
            },
            currentResolvedArtworkUri = { "" },
            prefetchAdjacentQueueArtwork = { _, _ -> },
            onCommitOnMain = { commits.add(it) },
        )

        // 先写入一次初始状态
        store.recordState(
            MediaPlaybackStateSnapshot(
                title = "Song",
                artist = "Artist",
                album = "Album",
                coverUrl = "",
                isPlaying = true,
                durationMs = 180_000L,
                positionMs = 1_000L,
                mediaId = "t1",
            ),
            nowWallMs = 100_000L,
        )

        // 纯进度心跳不应构建队列、解析封面 URI 或投递主线程提交
        coordinator.enqueue(
            makeRequest(
                generation = coordinator.nextGeneration(),
                positionMs = 15_000L,
                structuralChange = false,
                nowWallMs = 115_000L,
            ),
        )
        port.drainBackground()
        port.drainMain()

        assertEquals(0, queueBuilds.get())
        assertEquals(0, artworkResolves.get())
        assertTrue(commits.isEmpty())
        assertEquals(15_000L, store.load()?.recentTrack?.positionMs)
    }

    @Test
    fun coalescesBurstRequestsPreservingQueueCoverAndStructuralFlags() {
        val port = ManualSchedulerPort()
        val storage = InMemoryRecentStorage()
        val store = RecentPlaybackStore(storage = storage)
        val prefetched = mutableListOf<Pair<List<RecentPlaybackTrack>, String>>()
        val commits = mutableListOf<StateSyncMainCommit>()
        val trackQueue = listOf(RecentPlaybackTrack("t1", "Song 1", "Artist", "Album", "https://example.com/a.jpg", 180_000L))

        val coordinator = MediaStateSyncCoordinator(
            schedulerClock = port,
            isAlive = { true },
            recentPlaybackStore = { store },
            buildSessionQueueIfChanged = { tracks, _, _ ->
                SessionQueueSyncResult(
                    boundedTracks = tracks,
                    queueItems = emptyList(),
                    queueItemIdToMediaId = LinkedHashMap(),
                    queueTitle = "Queue",
                )
            },
            resolveCurrentTrackArtworkUri = { coverUrl, _, _, _, _, _ -> coverUrl },
            currentResolvedArtworkUri = { "" },
            prefetchAdjacentQueueArtwork = { q, id -> prefetched.add(q to id) },
            onCommitOnMain = { commits.add(it) },
        )

        // 连续入队：第一条携带结构变更+队列+封面，第二条为省略重字段的纯进度心跳
        coordinator.enqueue(
            makeRequest(
                generation = coordinator.nextGeneration(),
                mediaId = "t1",
                title = "Song 1",
                coverUrl = "https://example.com/a.jpg",
                coverProvided = true,
                positionMs = 1_000L,
                queue = trackQueue,
                queueProvided = true,
                trackChanged = true,
                queueInputChanged = true,
                structuralChange = true,
            ),
        )
        coordinator.enqueue(
            makeRequest(
                generation = coordinator.nextGeneration(),
                mediaId = "t1",
                title = "Song 1",
                coverUrl = "",
                coverProvided = false,
                positionMs = 4_000L,
                queue = emptyList(),
                queueProvided = false,
                structuralChange = false,
            ),
        )

        // 两次入队仅调度一次后台 drain，并保留结构变更、队列与封面信息
        assertEquals(1, port.bgTasks.size)
        port.drainBackground()
        port.drainMain()

        assertEquals(1, prefetched.size)
        assertEquals("t1", prefetched[0].second)
        assertEquals(1, commits.size)
        assertTrue(commits[0].request.structuralChange)
        assertTrue(commits[0].request.trackChanged)
        assertEquals("https://example.com/a.jpg", commits[0].request.snapshot.coverUrl)
        assertEquals(1, commits[0].queueSyncResult?.boundedTracks?.size)
        assertEquals(4_000L, store.load()?.recentTrack?.positionMs)
    }

    @Test
    fun staleGenerationAndInvalidatePendingDropQueuedMainCommits() {
        val port = ManualSchedulerPort()
        val commits = mutableListOf<StateSyncMainCommit>()
        val coordinator = MediaStateSyncCoordinator(
            schedulerClock = port,
            isAlive = { true },
            recentPlaybackStore = { null },
            buildSessionQueueIfChanged = { _, _, _ -> null },
            resolveCurrentTrackArtworkUri = { _, _, _, _, _, _ -> "content://art/1" },
            currentResolvedArtworkUri = { "" },
            prefetchAdjacentQueueArtwork = { _, _ -> },
            onCommitOnMain = { commits.add(it) },
        )

        val gen1 = coordinator.nextGeneration()
        coordinator.enqueue(
            makeRequest(
                generation = gen1,
                structuralChange = true,
                trackChanged = true,
            ),
        )
        port.drainBackground()
        assertEquals(1, port.mainTasks.size)

        // 在主线程提交执行前调用 invalidatePending（模拟服务销毁或停止）
        coordinator.invalidatePending()
        port.drainMain()
        assertTrue("Stale main commit must be dropped after invalidatePending()", commits.isEmpty())
    }

    @Test
    fun recoversGracefullyAfterExecutorRejection() {
        val port = ManualSchedulerPort()
        val warnings = mutableListOf<String>()
        val commits = mutableListOf<StateSyncMainCommit>()
        val coordinator = MediaStateSyncCoordinator(
            schedulerClock = port,
            isAlive = { true },
            recentPlaybackStore = { null },
            buildSessionQueueIfChanged = { _, _, _ -> null },
            resolveCurrentTrackArtworkUri = { _, _, _, _, _, _ -> "content://art/ok" },
            currentResolvedArtworkUri = { "" },
            prefetchAdjacentQueueArtwork = { _, _ -> },
            onCommitOnMain = { commits.add(it) },
            logWarn = { warnings.add(it) },
        )

        port.rejectNextSubmit = true
        coordinator.enqueue(
            makeRequest(
                generation = coordinator.nextGeneration(),
                structuralChange = true,
                forceMetadataSync = true,
            ),
        )
        assertEquals(1, warnings.size)
        assertTrue(port.bgTasks.isEmpty())

        // 线程池恢复后，后续入队应重新正常调度并完成主线程提交
        coordinator.enqueue(
            makeRequest(
                generation = coordinator.nextGeneration(),
                structuralChange = true,
                forceMetadataSync = true,
            ),
        )
        assertEquals(1, port.bgTasks.size)
        port.drainBackground()
        port.drainMain()
        assertEquals(1, commits.size)
        assertEquals("content://art/ok", commits[0].resolvedArtworkUri)
    }

    @Test
    fun queueInputSignatureDistinguishesExplicitEmptyFromOmitted() {
        assertEquals("explicit_empty", MediaStateSyncCoordinator.computeQueueInputSignature(emptyList(), queueProvided = true))
        assertEquals("omitted", MediaStateSyncCoordinator.computeQueueInputSignature(emptyList(), queueProvided = false))
        val sigA = MediaStateSyncCoordinator.computeQueueInputSignature(
            listOf(RecentPlaybackTrack("a", "Title", "Artist", "Album", "", 1000L)),
            queueProvided = true,
        )
        val sigB = MediaStateSyncCoordinator.computeQueueInputSignature(
            listOf(RecentPlaybackTrack("b", "Title", "Artist", "Album", "", 1000L)),
            queueProvided = true,
        )
        assertNotEquals(sigA, sigB)
    }
}
