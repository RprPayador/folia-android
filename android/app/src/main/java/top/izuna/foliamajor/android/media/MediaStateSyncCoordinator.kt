package top.izuna.foliamajor.android.media

import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import java.util.concurrent.atomic.AtomicReference

// 心跳状态同步卸载协作者，负责后台串行合并、代际淘汰、封面预取与主线程提交桥接。

internal data class StateSyncTaskRequest(
    val generation: Long,
    val snapshot: MediaPlaybackStateSnapshot,
    val mediaId: String,
    val title: String,
    val artist: String,
    val album: String,
    val coverUrl: String,
    val durationMs: Long,
    val trackChanged: Boolean,
    val coverChanged: Boolean,
    val queueInputChanged: Boolean,
    val structuralChange: Boolean,
    val revalidateQueueArtwork: Boolean = false,
    val forceQueueSync: Boolean = false,
    val forceMetadataSync: Boolean = false,
    val refreshMetadataArtworkUri: Boolean = false,
    val shouldNotifyBrowseChildren: Boolean = false,
    val nowWallMs: Long = 0L,
)

internal data class StateSyncMainCommit(
    val request: StateSyncTaskRequest,
    val queueSyncResult: SessionQueueSyncResult?,
    val resolvedArtworkUri: String,
)

internal class MediaStateSyncCoordinator(
    private val schedulerClock: MediaPlaybackSchedulerClockPort,
    private val isAlive: () -> Boolean,
    private val recentPlaybackStore: () -> RecentPlaybackStore?,
    private val buildSessionQueueIfChanged: (
        tracks: List<RecentPlaybackTrack>,
        force: Boolean,
        revalidateArtwork: Boolean,
    ) -> SessionQueueSyncResult?,
    private val resolveCurrentTrackArtworkUri: (
        coverUrl: String,
        mediaId: String,
        title: String,
        artist: String,
        album: String,
        force: Boolean,
    ) -> String,
    private val currentResolvedArtworkUri: () -> String,
    private val prefetchAdjacentQueueArtwork: (queue: List<RecentPlaybackTrack>, activeMediaId: String) -> Unit,
    private val onCommitOnMain: (StateSyncMainCommit) -> Unit,
    private val logWarn: (String) -> Unit = {},
) {
    companion object {
        internal fun computeQueueInputSignature(
            queue: List<RecentPlaybackTrack>,
            queueProvided: Boolean,
        ): String {
            val bounded = queue.take(RecentPlaybackStore.MAX_QUEUE_ITEMS)
            if (bounded.isEmpty()) {
                return if (queueProvided) "explicit_empty" else "omitted"
            }
            return bounded.joinToString("\n") { item ->
                val itemTitle = item.title.trim()
                val itemMediaId = item.mediaId.trim().ifEmpty {
                    RecentPlaybackStore.buildFallbackMediaId(itemTitle, item.artist, item.album)
                }
                "$itemMediaId|$itemTitle|${item.artist.trim()}|${item.album.trim()}|${item.coverUrl.trim()}|${item.durationMs.coerceAtLeast(0L)}|${item.requiresNetwork}"
            }
        }
    }

    private val stateSyncGeneration = AtomicLong(0L)
    private val pendingStateSyncRequest = AtomicReference<StateSyncTaskRequest?>(null)
    private val stateSyncDrainScheduled = AtomicBoolean(false)

    fun nextGeneration(): Long = stateSyncGeneration.incrementAndGet()

    fun currentGeneration(): Long = stateSyncGeneration.get()

    /** 递增代际号并清空待执行请求，用于服务停止或销毁时淘汰所有在途同步。 */
    fun invalidatePending() {
        stateSyncGeneration.incrementAndGet()
        pendingStateSyncRequest.set(null)
    }

    fun enqueue(request: StateSyncTaskRequest) {
        if (!isAlive()) return
        coalesceRequest(request)
        if (stateSyncDrainScheduled.compareAndSet(false, true)) {
            submitDrainSafely()
        }
    }

    /** 将高频状态同步请求与待处理请求原子合并，保留任一方的结构与封面/队列变更标记。 */
    private fun coalesceRequest(incoming: StateSyncTaskRequest) {
        while (true) {
            val prev = pendingStateSyncRequest.get()
            val merged = if (prev == null) {
                incoming
            } else {
                val mergedSnapshot = incoming.snapshot.copy(
                    queue = if (incoming.snapshot.queueProvided || incoming.snapshot.queue.isNotEmpty()) {
                        incoming.snapshot.queue
                    } else {
                        prev.snapshot.queue
                    },
                    queueProvided = incoming.snapshot.queueProvided || prev.snapshot.queueProvided,
                    coverUrl = if (incoming.snapshot.coverProvided) incoming.snapshot.coverUrl else prev.snapshot.coverUrl,
                    coverProvided = incoming.snapshot.coverProvided || prev.snapshot.coverProvided,
                )
                incoming.copy(
                    snapshot = mergedSnapshot,
                    trackChanged = prev.trackChanged || incoming.trackChanged,
                    coverChanged = prev.coverChanged || incoming.coverChanged,
                    queueInputChanged = prev.queueInputChanged || incoming.queueInputChanged,
                    structuralChange = prev.structuralChange || incoming.structuralChange,
                    revalidateQueueArtwork = prev.revalidateQueueArtwork || incoming.revalidateQueueArtwork,
                    forceQueueSync = prev.forceQueueSync || incoming.forceQueueSync,
                    forceMetadataSync = prev.forceMetadataSync || incoming.forceMetadataSync,
                    refreshMetadataArtworkUri = prev.refreshMetadataArtworkUri || incoming.refreshMetadataArtworkUri,
                    shouldNotifyBrowseChildren = prev.shouldNotifyBrowseChildren || incoming.shouldNotifyBrowseChildren,
                )
            }
            if (pendingStateSyncRequest.compareAndSet(prev, merged)) {
                return
            }
        }
    }

    private fun submitDrainSafely() {
        if (!isAlive()) {
            stateSyncDrainScheduled.set(false)
            return
        }
        try {
            schedulerClock.submitStateSyncTask(Runnable { drainPending() })
        } catch (err: RejectedExecutionException) {
            stateSyncDrainScheduled.set(false)
            logWarn("[MediaPlaybackService] State sync task rejected by executor (${err.javaClass.simpleName})")
        } catch (err: Exception) {
            stateSyncDrainScheduled.set(false)
            logWarn("[MediaPlaybackService] Failed to submit state sync task (${err.javaClass.simpleName})")
        }
    }

    private fun drainPending() {
        try {
            while (isAlive() && !Thread.currentThread().isInterrupted) {
                val request = pendingStateSyncRequest.getAndSet(null) ?: break
                if (request.generation != stateSyncGeneration.get()) {
                    continue
                }
                processInBackground(request)
            }
        } finally {
            stateSyncDrainScheduled.set(false)
            if (pendingStateSyncRequest.get() != null && isAlive() && !Thread.currentThread().isInterrupted) {
                if (stateSyncDrainScheduled.compareAndSet(false, true)) {
                    submitDrainSafely()
                }
            }
        }
    }

    private fun processInBackground(request: StateSyncTaskRequest) {
        if (!isAlive() || request.generation != stateSyncGeneration.get()) return

        if (
            !request.structuralChange &&
            !request.revalidateQueueArtwork &&
            !request.refreshMetadataArtworkUri &&
            !request.forceQueueSync &&
            !request.forceMetadataSync
        ) {
            if (request.snapshot.title.isNotBlank()) {
                recentPlaybackStore()?.recordPositionUpdate(
                    mediaId = request.mediaId,
                    positionMs = request.snapshot.positionMs,
                    durationMs = request.durationMs,
                    nowWallMs = request.nowWallMs,
                )
            }
            return
        }

        val recordedSnapshot = if (request.structuralChange && request.snapshot.title.isNotBlank()) {
            recentPlaybackStore()?.recordState(
                state = request.snapshot.copy(
                    mediaId = request.mediaId,
                    coverUrl = request.coverUrl,
                    coverProvided = true,
                ),
                nowWallMs = request.nowWallMs,
            )
        } else {
            null
        }
        if (!isAlive() || request.generation != stateSyncGeneration.get()) return

        val queueToSync = recordedSnapshot?.queue ?: request.snapshot.queue
        val shouldSyncQueue = request.forceQueueSync ||
            request.revalidateQueueArtwork ||
            (request.structuralChange && (request.snapshot.queueProvided || queueToSync.isNotEmpty()))
        val queueSyncResult = if (shouldSyncQueue) {
            buildSessionQueueIfChanged(
                queueToSync,
                request.forceQueueSync,
                request.revalidateQueueArtwork,
            )
        } else {
            null
        }
        if (!isAlive() || request.generation != stateSyncGeneration.get()) return

        if (queueToSync.isNotEmpty() && (request.trackChanged || request.queueInputChanged || request.forceQueueSync)) {
            prefetchAdjacentQueueArtwork(queueToSync, request.mediaId)
        }
        if (!isAlive() || request.generation != stateSyncGeneration.get()) return

        val shouldResolveArtworkUri = request.structuralChange ||
            request.refreshMetadataArtworkUri ||
            request.forceMetadataSync
        val resolvedArtworkUri = if (shouldResolveArtworkUri) {
            resolveCurrentTrackArtworkUri(
                request.coverUrl,
                request.mediaId,
                request.title,
                request.artist,
                request.album,
                request.forceMetadataSync || request.refreshMetadataArtworkUri,
            )
        } else {
            currentResolvedArtworkUri()
        }
        if (!isAlive() || request.generation != stateSyncGeneration.get()) return

        val needsMainCommit = queueSyncResult != null ||
            resolvedArtworkUri != currentResolvedArtworkUri() ||
            request.forceMetadataSync ||
            request.trackChanged ||
            request.shouldNotifyBrowseChildren
        if (!needsMainCommit) return

        val commit = StateSyncMainCommit(
            request = request,
            queueSyncResult = queueSyncResult,
            resolvedArtworkUri = resolvedArtworkUri,
        )
        if (schedulerClock.isOnMainThread()) {
            commitOnMain(commit)
        } else {
            schedulerClock.postToMain(Runnable { commitOnMain(commit) })
        }
    }

    private fun commitOnMain(commit: StateSyncMainCommit) {
        if (!isAlive() || commit.request.generation != stateSyncGeneration.get()) return
        onCommitOnMain(commit)
    }
}
