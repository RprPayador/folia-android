package top.izuna.foliamajor.android.media

import android.net.wifi.WifiManager
import android.os.Build
import android.util.Log
import top.izuna.foliamajor.android.isAtLeastSdk

internal interface WifiLockHandle {
    val isHeld: Boolean
    fun acquire()
    fun release()
}

/**
 * Pure Kotlin policy deciding WakeLock sliding-lease renewal and on-demand WifiLock ownership
 * based on playback activity and whether the current track requires network streaming.
 */
internal object PlaybackPowerLockPolicy {
    /** Default sliding lease duration (10 minutes). */
    const val DEFAULT_WAKE_LOCK_LEASE_MS = 10 * 60 * 1000L

    /** Minimum throttle interval between WakeLock renewals (60 seconds). */
    const val DEFAULT_WAKE_LOCK_MIN_RENEW_INTERVAL_MS = 60_000L

    /** Maximum continuous duration to hold WakeLock/WifiLock while stalled in pure buffering (90 seconds). */
    const val DEFAULT_BUFFERING_LOCK_BUDGET_MS = 90_000L

    /**
     * Returns true when the WakeLock should be acquired or renewed: either it is not currently
     * held, or at least `minRenewIntervalMs` have elapsed since the previous acquisition.
     */
    fun shouldAcquireOrRenewWakeLock(
        isHeld: Boolean,
        lastAcquiredAtElapsedMs: Long,
        nowElapsedMs: Long,
        minRenewIntervalMs: Long = DEFAULT_WAKE_LOCK_MIN_RENEW_INTERVAL_MS,
    ): Boolean {
        if (!isHeld) return true
        if (lastAcquiredAtElapsedMs == Long.MIN_VALUE) return true
        return (nowElapsedMs - lastAcquiredAtElapsedMs) >= minRenewIntervalMs
    }

    /**
     * Returns true when at least one active Android playback configuration carries `USAGE_MEDIA`.
     */
    fun hasActiveMediaPlaybackUsage(activeUsages: Collection<Int>): Boolean =
        activeUsages.any { AudioInterruptionPolicy.isMediaUsage(it) }

    /**
     * Returns true when the service is stuck in pure buffering (`!isPlaying && isBuffering`)
     * beyond `maxBufferingLockMs`.
     */
    fun isBufferingLockBudgetExceeded(
        isPlaying: Boolean,
        isBuffering: Boolean,
        bufferingStartedAtElapsedMs: Long,
        nowElapsedMs: Long,
        maxBufferingLockMs: Long = DEFAULT_BUFFERING_LOCK_BUDGET_MS,
    ): Boolean {
        if (isPlaying || !isBuffering) return false
        if (bufferingStartedAtElapsedMs == Long.MIN_VALUE) return false
        return (nowElapsedMs - bufferingStartedAtElapsedMs) >= maxBufferingLockMs
    }

    /**
     * Decides whether `PlaybackWakeLockController` should continue renewing `PARTIAL_WAKE_LOCK`.
     * - While actively playing: renews normally before heartbeat expiry; once JS heartbeats expire
     *   (e.g. screen-off / Doze timer throttling), falls back to the read-only native audio probe.
     * - While purely buffering: renews only within `maxBufferingLockMs` and while heartbeats are fresh.
     */
    fun shouldContinueWakeLockRenewal(
        isPlaying: Boolean,
        isBuffering: Boolean,
        nowElapsedMs: Long,
        lastHeartbeatAtElapsedMs: Long,
        leaseMs: Long = DEFAULT_WAKE_LOCK_LEASE_MS,
        bufferingStartedAtElapsedMs: Long = Long.MIN_VALUE,
        maxBufferingLockMs: Long = DEFAULT_BUFFERING_LOCK_BUDGET_MS,
        isNativeAudioActive: () -> Boolean = { false },
    ): Boolean {
        val heartbeatExpired = lastHeartbeatAtElapsedMs != Long.MIN_VALUE &&
            (nowElapsedMs - lastHeartbeatAtElapsedMs) >= leaseMs
        if (isPlaying) {
            return if (!heartbeatExpired) true else isNativeAudioActive()
        }
        if (isBuffering) {
            if (heartbeatExpired) return false
            return !isBufferingLockBudgetExceeded(
                isPlaying = false,
                isBuffering = true,
                bufferingStartedAtElapsedMs = bufferingStartedAtElapsedMs,
                nowElapsedMs = nowElapsedMs,
                maxBufferingLockMs = maxBufferingLockMs,
            )
        }
        return false
    }

    /**
     * Returns true only when active playback/buffering requires network access.
     * Local SAF / offline tracks must never hold a WifiLock.
     */
    fun shouldHoldWifiLock(isActive: Boolean, requiresNetwork: Boolean): Boolean =
        isActive && requiresNetwork

    /**
     * Tiered WifiLock policy that distinguishes active playback, transition grace, and
     * budget-bounded pure buffering.
     */
    fun shouldHoldWifiLock(
        isPlaying: Boolean,
        isBuffering: Boolean,
        requiresNetwork: Boolean,
        inTransitionGrace: Boolean = false,
        bufferingBudgetExceeded: Boolean = false,
    ): Boolean {
        if (!requiresNetwork) return false
        if (isPlaying || inTransitionGrace) return true
        return isBuffering && !bufferingBudgetExceeded
    }

    /**
     * Releases WifiLock immediately when playback pauses due to a transient external interruption
     * (call / alarm) so high-power Wi-Fi locks are never held for the 120s interruption grace window.
     */
    fun shouldReleaseWifiLockImmediatelyOnPause(pausedByExternalInterruption: Boolean): Boolean =
        pausedByExternalInterruption

    /**
     * Selects the appropriate WifiLock mode for the Android API level:
     * - API 29..33: `WIFI_MODE_FULL_HIGH_PERF` (lower power than `WIFI_MODE_FULL_LOW_LATENCY`)
     * - API 34+: `WIFI_MODE_FULL_LOW_LATENCY` (since `WIFI_MODE_FULL_HIGH_PERF` is a no-op on API 34+)
     * - API < 29: `WIFI_MODE_FULL_HIGH_PERF`
     */
    fun resolveWifiLockMode(sdkInt: Int = Build.VERSION.SDK_INT): Int =
        if (isAtLeastSdk(Build.VERSION_CODES.UPSIDE_DOWN_CAKE) { sdkInt }) {
            WifiManager.WIFI_MODE_FULL_LOW_LATENCY
        } else {
            @Suppress("DEPRECATION")
            WifiManager.WIFI_MODE_FULL_HIGH_PERF
        }

    /**
     * Synchronizes a `WifiLockHandle` according to `shouldHold`. Idempotent and exception-safe.
     */
    fun syncWifiLock(handle: WifiLockHandle?, shouldHold: Boolean) {
        if (handle == null) return
        try {
            if (shouldHold) {
                if (!handle.isHeld) {
                    handle.acquire()
                }
            } else if (handle.isHeld) {
                handle.release()
            }
        } catch (err: Exception) {
            // Ignore lock failures on restricted OEM builds
            val action = if (shouldHold) "acquire" else "release"
            Log.w(MediaPlaybackService.TAG, "[WifiLock] Failed to $action WifiLock (${err.javaClass.simpleName})")
        }
    }
}
