package top.izuna.foliamajor.android.media

import android.net.wifi.WifiManager
import android.os.Build
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

// PlaybackPowerLockPolicy 纯 JVM 单元测试：完整覆盖全部 9 个 WakeLock / WifiLock 策略函数与边界条件。

class PlaybackPowerLockPolicyTest {

    private class FakeWifiLockHandle(
        initialHeld: Boolean = false,
        private val acquireFailure: Exception? = null,
        private val releaseFailure: Exception? = null,
    ) : WifiLockHandle {
        private var held: Boolean = initialHeld
        var acquireCalls: Int = 0
            private set
        var releaseCalls: Int = 0
            private set

        override val isHeld: Boolean
            get() = held

        override fun acquire() {
            acquireCalls += 1
            acquireFailure?.let { throw it }
            held = true
        }

        override fun release() {
            releaseCalls += 1
            releaseFailure?.let { throw it }
            held = false
        }
    }

    @Test
    fun shouldAcquireOrRenewWakeLockRespectsHeldStateSentinelAndInterval() {
        // 未持有时无论时间差如何均应立即获取
        assertTrue(
            PlaybackPowerLockPolicy.shouldAcquireOrRenewWakeLock(
                isHeld = false,
                lastAcquiredAtElapsedMs = 10_000L,
                nowElapsedMs = 10_000L,
            ),
        )
        // 已持有但尚未记录上次获取时间（Long.MIN_VALUE）时应续租
        assertTrue(
            PlaybackPowerLockPolicy.shouldAcquireOrRenewWakeLock(
                isHeld = true,
                lastAcquiredAtElapsedMs = Long.MIN_VALUE,
                nowElapsedMs = 5_000L,
            ),
        )
        // 默认 60_000ms 节流边界：59_999ms 不续租，达到 60_000ms 触发续租
        val acquiredAt = 100_000L
        val interval = PlaybackPowerLockPolicy.DEFAULT_WAKE_LOCK_MIN_RENEW_INTERVAL_MS
        assertEquals(60_000L, interval)
        assertFalse(
            PlaybackPowerLockPolicy.shouldAcquireOrRenewWakeLock(
                isHeld = true,
                lastAcquiredAtElapsedMs = acquiredAt,
                nowElapsedMs = acquiredAt + interval - 1L,
            ),
        )
        assertTrue(
            PlaybackPowerLockPolicy.shouldAcquireOrRenewWakeLock(
                isHeld = true,
                lastAcquiredAtElapsedMs = acquiredAt,
                nowElapsedMs = acquiredAt + interval,
            ),
        )
        // 自定义节流间隔边界
        assertFalse(
            PlaybackPowerLockPolicy.shouldAcquireOrRenewWakeLock(
                isHeld = true,
                lastAcquiredAtElapsedMs = 1_000L,
                nowElapsedMs = 10_999L,
                minRenewIntervalMs = 10_000L,
            ),
        )
        assertTrue(
            PlaybackPowerLockPolicy.shouldAcquireOrRenewWakeLock(
                isHeld = true,
                lastAcquiredAtElapsedMs = 1_000L,
                nowElapsedMs = 11_000L,
                minRenewIntervalMs = 10_000L,
            ),
        )
    }

    @Test
    fun hasActiveMediaPlaybackUsageDetectsMediaUsageOnly() {
        val usageMedia = 1
        assertTrue(AudioInterruptionPolicy.isMediaUsage(usageMedia))

        assertFalse(PlaybackPowerLockPolicy.hasActiveMediaPlaybackUsage(emptyList()))
        assertFalse(PlaybackPowerLockPolicy.hasActiveMediaPlaybackUsage(listOf(0, 2, 3, 4, 6, 12, 16)))
        assertTrue(PlaybackPowerLockPolicy.hasActiveMediaPlaybackUsage(listOf(usageMedia)))
        assertTrue(PlaybackPowerLockPolicy.hasActiveMediaPlaybackUsage(listOf(4, usageMedia, 12)))
    }

    @Test
    fun isBufferingLockBudgetExceededEnforces90SecondPureBufferingCap() {
        val startedAt = 50_000L
        val budget = PlaybackPowerLockPolicy.DEFAULT_BUFFERING_LOCK_BUDGET_MS
        assertEquals(90_000L, budget)

        // 播放中、非缓冲态或未记录起始时间均不超预算
        assertFalse(
            PlaybackPowerLockPolicy.isBufferingLockBudgetExceeded(
                isPlaying = true,
                isBuffering = true,
                bufferingStartedAtElapsedMs = startedAt,
                nowElapsedMs = startedAt + budget + 10_000L,
            ),
        )
        assertFalse(
            PlaybackPowerLockPolicy.isBufferingLockBudgetExceeded(
                isPlaying = false,
                isBuffering = false,
                bufferingStartedAtElapsedMs = startedAt,
                nowElapsedMs = startedAt + budget + 10_000L,
            ),
        )
        assertFalse(
            PlaybackPowerLockPolicy.isBufferingLockBudgetExceeded(
                isPlaying = false,
                isBuffering = true,
                bufferingStartedAtElapsedMs = Long.MIN_VALUE,
                nowElapsedMs = startedAt + budget + 10_000L,
            ),
        )

        // 纯缓冲态：89_999ms 未超时，达到 90_000ms 超时
        assertFalse(
            PlaybackPowerLockPolicy.isBufferingLockBudgetExceeded(
                isPlaying = false,
                isBuffering = true,
                bufferingStartedAtElapsedMs = startedAt,
                nowElapsedMs = startedAt + 89_999L,
            ),
        )
        assertTrue(
            PlaybackPowerLockPolicy.isBufferingLockBudgetExceeded(
                isPlaying = false,
                isBuffering = true,
                bufferingStartedAtElapsedMs = startedAt,
                nowElapsedMs = startedAt + 90_000L,
            ),
        )
    }

    @Test
    fun shouldContinueWakeLockRenewalCoversPlayingAndPausedStates() {
        val leaseMs = PlaybackPowerLockPolicy.DEFAULT_WAKE_LOCK_LEASE_MS
        val heartbeatAt = 200_000L

        // 播放态 + 心跳新鲜：直接续租，不触发原生音频探针
        var probeInvoked = false
        assertTrue(
            PlaybackPowerLockPolicy.shouldContinueWakeLockRenewal(
                isPlaying = true,
                isBuffering = false,
                nowElapsedMs = heartbeatAt + leaseMs - 1L,
                lastHeartbeatAtElapsedMs = heartbeatAt,
                leaseMs = leaseMs,
                isNativeAudioActive = {
                    probeInvoked = true
                    false
                },
            ),
        )
        assertFalse(probeInvoked)

        // 播放态 + 心跳达到 leaseMs：回退到原生音频探针
        assertTrue(
            PlaybackPowerLockPolicy.shouldContinueWakeLockRenewal(
                isPlaying = true,
                isBuffering = false,
                nowElapsedMs = heartbeatAt + leaseMs,
                lastHeartbeatAtElapsedMs = heartbeatAt,
                leaseMs = leaseMs,
                isNativeAudioActive = { true },
            ),
        )
        assertFalse(
            PlaybackPowerLockPolicy.shouldContinueWakeLockRenewal(
                isPlaying = true,
                isBuffering = false,
                nowElapsedMs = heartbeatAt + leaseMs,
                lastHeartbeatAtElapsedMs = heartbeatAt,
                leaseMs = leaseMs,
                isNativeAudioActive = { false },
            ),
        )

        // 暂停且非缓冲态：始终返回 false
        assertFalse(
            PlaybackPowerLockPolicy.shouldContinueWakeLockRenewal(
                isPlaying = false,
                isBuffering = false,
                nowElapsedMs = heartbeatAt + 1_000L,
                lastHeartbeatAtElapsedMs = heartbeatAt,
                leaseMs = leaseMs,
                isNativeAudioActive = { true },
            ),
        )
    }

    @Test
    fun shouldContinueWakeLockRenewalCoversBufferingBudgetAndHeartbeatExpiry() {
        val leaseMs = PlaybackPowerLockPolicy.DEFAULT_WAKE_LOCK_LEASE_MS
        val heartbeatAt = 200_000L
        val bufferingStart = heartbeatAt

        // 纯缓冲态 + 心跳新鲜 + 未超 90 秒预算：允许续租
        assertTrue(
            PlaybackPowerLockPolicy.shouldContinueWakeLockRenewal(
                isPlaying = false,
                isBuffering = true,
                nowElapsedMs = bufferingStart + 89_999L,
                lastHeartbeatAtElapsedMs = heartbeatAt,
                leaseMs = leaseMs,
                bufferingStartedAtElapsedMs = bufferingStart,
            ),
        )

        // 纯缓冲态 + 达到 90 秒预算：即使原生探针为 true 也不再续租
        assertFalse(
            PlaybackPowerLockPolicy.shouldContinueWakeLockRenewal(
                isPlaying = false,
                isBuffering = true,
                nowElapsedMs = bufferingStart + 90_000L,
                lastHeartbeatAtElapsedMs = heartbeatAt,
                leaseMs = leaseMs,
                bufferingStartedAtElapsedMs = bufferingStart,
                isNativeAudioActive = { true },
            ),
        )

        // 纯缓冲态 + 心跳过期（即使未超 90 秒缓冲预算且原生探针为 true）：不再续租
        assertFalse(
            PlaybackPowerLockPolicy.shouldContinueWakeLockRenewal(
                isPlaying = false,
                isBuffering = true,
                nowElapsedMs = heartbeatAt + leaseMs,
                lastHeartbeatAtElapsedMs = heartbeatAt,
                leaseMs = leaseMs,
                bufferingStartedAtElapsedMs = heartbeatAt + leaseMs - 1_000L,
                isNativeAudioActive = { true },
            ),
        )
    }

    @Test
    fun shouldHoldWifiLockTwoArgCoversAllBooleanCombinations() {
        assertTrue(PlaybackPowerLockPolicy.shouldHoldWifiLock(isActive = true, requiresNetwork = true))
        assertFalse(PlaybackPowerLockPolicy.shouldHoldWifiLock(isActive = true, requiresNetwork = false))
        assertFalse(PlaybackPowerLockPolicy.shouldHoldWifiLock(isActive = false, requiresNetwork = true))
        assertFalse(PlaybackPowerLockPolicy.shouldHoldWifiLock(isActive = false, requiresNetwork = false))
    }

    @Test
    fun shouldHoldWifiLockFiveArgCoversFullTieredMatrix() {
        // 离线曲目恒不持有 WifiLock
        for (isPlaying in listOf(false, true)) {
            for (isBuffering in listOf(false, true)) {
                for (inTransitionGrace in listOf(false, true)) {
                    for (budgetExceeded in listOf(false, true)) {
                        assertFalse(
                            PlaybackPowerLockPolicy.shouldHoldWifiLock(
                                isPlaying = isPlaying,
                                isBuffering = isBuffering,
                                requiresNetwork = false,
                                inTransitionGrace = inTransitionGrace,
                                bufferingBudgetExceeded = budgetExceeded,
                            ),
                        )
                    }
                }
            }
        }

        // 在线播放：恒持有（即便 bufferingBudgetExceeded = true）
        assertTrue(
            PlaybackPowerLockPolicy.shouldHoldWifiLock(
                isPlaying = true,
                isBuffering = false,
                requiresNetwork = true,
                inTransitionGrace = false,
                bufferingBudgetExceeded = true,
            ),
        )
        // 在线切歌过渡宽限：恒持有
        assertTrue(
            PlaybackPowerLockPolicy.shouldHoldWifiLock(
                isPlaying = false,
                isBuffering = false,
                requiresNetwork = true,
                inTransitionGrace = true,
                bufferingBudgetExceeded = true,
            ),
        )
        // 在线纯缓冲：未超预算持有，超预算释放
        assertTrue(
            PlaybackPowerLockPolicy.shouldHoldWifiLock(
                isPlaying = false,
                isBuffering = true,
                requiresNetwork = true,
                inTransitionGrace = false,
                bufferingBudgetExceeded = false,
            ),
        )
        assertFalse(
            PlaybackPowerLockPolicy.shouldHoldWifiLock(
                isPlaying = false,
                isBuffering = true,
                requiresNetwork = true,
                inTransitionGrace = false,
                bufferingBudgetExceeded = true,
            ),
        )
        // 在线静止：释放
        assertFalse(
            PlaybackPowerLockPolicy.shouldHoldWifiLock(
                isPlaying = false,
                isBuffering = false,
                requiresNetwork = true,
                inTransitionGrace = false,
                bufferingBudgetExceeded = false,
            ),
        )
    }

    @Test
    fun shouldReleaseWifiLockImmediatelyOnPauseMapsExternalInterruptionDirectly() {
        assertTrue(PlaybackPowerLockPolicy.shouldReleaseWifiLockImmediatelyOnPause(pausedByExternalInterruption = true))
        assertFalse(PlaybackPowerLockPolicy.shouldReleaseWifiLockImmediatelyOnPause(pausedByExternalInterruption = false))
    }

    @Test
    fun resolveWifiLockModeSelectsHighPerfBelowApi34AndLowLatencyFromApi34() {
        @Suppress("DEPRECATION")
        val highPerf = WifiManager.WIFI_MODE_FULL_HIGH_PERF
        val lowLatency = WifiManager.WIFI_MODE_FULL_LOW_LATENCY

        assertEquals(highPerf, PlaybackPowerLockPolicy.resolveWifiLockMode(Build.VERSION_CODES.P))
        assertEquals(highPerf, PlaybackPowerLockPolicy.resolveWifiLockMode(Build.VERSION_CODES.Q))
        assertEquals(highPerf, PlaybackPowerLockPolicy.resolveWifiLockMode(Build.VERSION_CODES.TIRAMISU))
        assertEquals(lowLatency, PlaybackPowerLockPolicy.resolveWifiLockMode(Build.VERSION_CODES.UPSIDE_DOWN_CAKE))
        assertEquals(lowLatency, PlaybackPowerLockPolicy.resolveWifiLockMode(Build.VERSION_CODES.UPSIDE_DOWN_CAKE + 1))
    }

    @Test
    fun syncWifiLockIsNullSafeIdempotentAndCatchesOemExceptions() {
        // null handle 安全空操作
        PlaybackPowerLockPolicy.syncWifiLock(handle = null, shouldHold = true)
        PlaybackPowerLockPolicy.syncWifiLock(handle = null, shouldHold = false)

        // 幂等 acquire / release
        val handle = FakeWifiLockHandle(initialHeld = false)
        PlaybackPowerLockPolicy.syncWifiLock(handle, shouldHold = false)
        assertEquals(0, handle.acquireCalls)
        assertEquals(0, handle.releaseCalls)

        PlaybackPowerLockPolicy.syncWifiLock(handle, shouldHold = true)
        PlaybackPowerLockPolicy.syncWifiLock(handle, shouldHold = true)
        assertTrue(handle.isHeld)
        assertEquals(1, handle.acquireCalls)
        assertEquals(0, handle.releaseCalls)

        PlaybackPowerLockPolicy.syncWifiLock(handle, shouldHold = false)
        PlaybackPowerLockPolicy.syncWifiLock(handle, shouldHold = false)
        assertFalse(handle.isHeld)
        assertEquals(1, handle.acquireCalls)
        assertEquals(1, handle.releaseCalls)

        // acquire / release 抛 SecurityException 或 RuntimeException 时被捕获且不向外抛出
        val acquireSecurityFail = FakeWifiLockHandle(initialHeld = false, acquireFailure = SecurityException("oem denied"))
        PlaybackPowerLockPolicy.syncWifiLock(acquireSecurityFail, shouldHold = true)
        assertEquals(1, acquireSecurityFail.acquireCalls)
        assertFalse(acquireSecurityFail.isHeld)

        val acquireRuntimeFail = FakeWifiLockHandle(initialHeld = false, acquireFailure = RuntimeException("binder failed"))
        PlaybackPowerLockPolicy.syncWifiLock(acquireRuntimeFail, shouldHold = true)
        assertEquals(1, acquireRuntimeFail.acquireCalls)
        assertFalse(acquireRuntimeFail.isHeld)

        val releaseSecurityFail = FakeWifiLockHandle(initialHeld = true, releaseFailure = SecurityException("oem denied"))
        PlaybackPowerLockPolicy.syncWifiLock(releaseSecurityFail, shouldHold = false)
        assertEquals(1, releaseSecurityFail.releaseCalls)
        assertTrue(releaseSecurityFail.isHeld)

        val releaseRuntimeFail = FakeWifiLockHandle(initialHeld = true, releaseFailure = RuntimeException("under-locked"))
        PlaybackPowerLockPolicy.syncWifiLock(releaseRuntimeFail, shouldHold = false)
        assertEquals(1, releaseRuntimeFail.releaseCalls)
        assertTrue(releaseRuntimeFail.isHeld)
    }
}
