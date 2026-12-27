package top.izuna.foliamajor.android.media

import android.util.Log

// 管理后台播放期间的有界 PARTIAL_WAKE_LOCK 租约申请、周期续租、心跳校验与幂等释放。

internal interface WakeLockHandle {
    val isHeld: Boolean
    fun acquire(timeoutMs: Long)
    fun release()
}

internal interface WakeLockScheduler {
    fun schedule(delayMs: Long, task: Runnable)
    fun cancel(task: Runnable)
}

/**
 * Manages bounded-lease `PARTIAL_WAKE_LOCK` acquisition, periodic renewal during continuous
 * playback, and idempotent release on pause/stop/destroy so long screen-off sessions never
 * expire into CPU sleep and never leak battery when playback stops.
 */
internal class PlaybackWakeLockController(
    private val handle: WakeLockHandle,
    private val scheduler: WakeLockScheduler,
    private val nowElapsedMs: () -> Long,
    private val shouldKeepRenewing: () -> Boolean,
    private val leaseMs: Long = MediaPlaybackService.WAKE_LOCK_LEASE_MS,
    private val renewIntervalMs: Long = MediaPlaybackService.WAKE_LOCK_RENEW_INTERVAL_MS,
    private val isNativeAudioActive: () -> Boolean = { false },
    private val isBufferingOnly: () -> Boolean = { false },
    private val onLeaseExpired: () -> Unit = {},
) {
    init {
        require(leaseMs > 0L) { "leaseMs must be positive" }
        require(renewIntervalMs in 1L until leaseMs) { "renewIntervalMs must be in 1 until leaseMs" }
    }

    private var renewing: Boolean = false
    private var renewScheduled: Boolean = false
    private var lastAcquiredAtElapsedMs: Long = Long.MIN_VALUE
    private var lastHeartbeatAtElapsedMs: Long = Long.MIN_VALUE

    internal val renewRunnable: Runnable = Runnable { onRenewTick() }

    val isRenewalScheduled: Boolean
        get() = renewScheduled

    fun acquireForPlayback() {
        renewing = true
        val now = nowElapsedMs()
        lastHeartbeatAtElapsedMs = now
        val needsAcquire = PlaybackPowerLockPolicy.shouldAcquireOrRenewWakeLock(
            isHeld = handle.isHeld,
            lastAcquiredAtElapsedMs = lastAcquiredAtElapsedMs,
            nowElapsedMs = now,
            minRenewIntervalMs = renewIntervalMs,
        )
        if (needsAcquire) {
            acquireLease(now)
            rescheduleRenew()
        } else if (!renewScheduled) {
            val remainingMs = (renewIntervalMs - (now - lastAcquiredAtElapsedMs)).coerceAtLeast(1L)
            scheduleRenewAfter(remainingMs)
        }
    }

    fun acquireForTransition() {
        val now = nowElapsedMs()
        val needsAcquire = PlaybackPowerLockPolicy.shouldAcquireOrRenewWakeLock(
            isHeld = handle.isHeld,
            lastAcquiredAtElapsedMs = lastAcquiredAtElapsedMs,
            nowElapsedMs = now,
            minRenewIntervalMs = renewIntervalMs,
        )
        if (needsAcquire) {
            acquireLease(now)
        }
    }

    fun onPlaybackPaused() {
        renewing = false
        cancelRenew()
    }

    fun onRenewTick() {
        renewScheduled = false
        val now = nowElapsedMs()
        if (!renewing || !shouldKeepRenewing()) {
            renewing = false
            cancelRenew()
            return
        }
        val bufferingOnly = isBufferingOnly()
        val shouldContinue = PlaybackPowerLockPolicy.shouldContinueWakeLockRenewal(
            isPlaying = !bufferingOnly,
            isBuffering = bufferingOnly,
            nowElapsedMs = now,
            lastHeartbeatAtElapsedMs = lastHeartbeatAtElapsedMs,
            leaseMs = leaseMs,
            isNativeAudioActive = isNativeAudioActive,
        )
        if (!shouldContinue) {
            release()
            onLeaseExpired()
            return
        }
        acquireLease(now)
        rescheduleRenew()
    }

    fun release() {
        renewing = false
        cancelRenew()
        lastAcquiredAtElapsedMs = Long.MIN_VALUE
        lastHeartbeatAtElapsedMs = Long.MIN_VALUE
        try {
            if (handle.isHeld) {
                handle.release()
            }
        } catch (err: Exception) {
            // Ignore lock release failures on restricted OEM builds
            Log.w(MediaPlaybackService.TAG, "[WakeLock] Failed to release WakeLock (${err.javaClass.simpleName})")
        }
    }

    private fun acquireLease(now: Long) {
        try {
            handle.acquire(leaseMs)
            lastAcquiredAtElapsedMs = now
        } catch (err: Exception) {
            // Ignore lock acquisition failures on restricted OEM builds
            Log.w(MediaPlaybackService.TAG, "[WakeLock] Failed to acquire WakeLock lease (${err.javaClass.simpleName})")
        }
    }

    private fun rescheduleRenew() {
        scheduleRenewAfter(renewIntervalMs)
    }

    private fun scheduleRenewAfter(delayMs: Long) {
        scheduler.cancel(renewRunnable)
        renewScheduled = true
        scheduler.schedule(delayMs, renewRunnable)
    }

    private fun cancelRenew() {
        renewScheduled = false
        scheduler.cancel(renewRunnable)
    }
}
