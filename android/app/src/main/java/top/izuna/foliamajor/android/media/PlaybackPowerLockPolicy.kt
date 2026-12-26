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
     * Returns true only when active playback/buffering requires network access.
     * Local SAF / offline tracks must never hold a WifiLock.
     */
    fun shouldHoldWifiLock(isActive: Boolean, requiresNetwork: Boolean): Boolean =
        isActive && requiresNetwork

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
