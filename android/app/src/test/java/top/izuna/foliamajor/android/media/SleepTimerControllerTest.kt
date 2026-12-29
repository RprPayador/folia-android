package top.izuna.foliamajor.android.media

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.Future
import java.util.concurrent.atomic.AtomicInteger

// SleepTimerController 纯 JVM 单元测试：仅通过假端口对象验证单活覆盖、提前唤醒复排、原子防重与取消收尾。

class SleepTimerControllerTest {

    private data class DelayedTask(
        val runnable: Runnable,
        val delayMs: Long,
    )

    private class FakeSchedulerClockPort(
        var onMainThread: Boolean = true,
        var elapsedMs: Long = 10_000L,
        var wallMs: Long = 1_700_000_000_000L,
    ) : MediaPlaybackSchedulerClockPort {
        val postedMain = mutableListOf<Runnable>()
        val delayedTasks = mutableListOf<DelayedTask>()

        override fun isOnMainThread(): Boolean = onMainThread

        override fun postToMain(runnable: Runnable) {
            postedMain.add(runnable)
        }

        override fun postDelayedOnMain(runnable: Runnable, delayMs: Long) {
            delayedTasks.add(DelayedTask(runnable, delayMs))
        }

        override fun removeMainCallback(runnable: Runnable) {
            delayedTasks.removeAll { it.runnable === runnable }
        }

        override fun currentElapsedRealtimeMs(): Long = elapsedMs

        override fun currentWallTimeMs(): Long = wallMs

        override fun currentSleepTimerWallTimeMs(): Long = wallMs

        override fun submitStateSyncTask(task: Runnable): Future<*>? = null

        fun drainMain() {
            while (postedMain.isNotEmpty()) {
                postedMain.removeAt(0).run()
            }
        }
    }

    private class FakeAlarmPort : SleepTimerAlarmPort {
        val scheduled = mutableListOf<Pair<Long, String>>()
        val cancelCount = AtomicInteger(0)

        override fun scheduleInexactSleepTimerAlarm(triggerAtElapsedMs: Long, token: String) {
            scheduled.add(triggerAtElapsedMs to token)
        }

        override fun cancelInexactSleepTimerAlarm() {
            cancelCount.incrementAndGet()
        }
    }

    @Test
    fun singleActiveOverrideCancelsPreviousTimerAndIgnoresStaleToken() {
        val clock = FakeSchedulerClockPort(elapsedMs = 1_000L, wallMs = 500_000L)
        val alarms = FakeAlarmPort()
        var pendingMirror: SleepTimerSpec? = null
        val expired = mutableListOf<Pair<SleepTimerExpiredEvent, Long>>()
        val controller = SleepTimerController(
            schedulerClock = clock,
            alarmPort = alarms,
            isAlive = { true },
            onPendingSpecChanged = { pendingMirror = it },
            onExpired = { event, now -> expired.add(event to now) },
        )

        val firstSpec = SleepTimerSpec(token = "t-1", deadlineWallMs = 530_000L, triggerAtElapsedMs = 31_000L)
        controller.apply(firstSpec)
        assertEquals(firstSpec, controller.activeSpec)
        assertEquals(firstSpec, pendingMirror)
        assertEquals(1, clock.delayedTasks.size)
        assertEquals(30_000L, clock.delayedTasks[0].delayMs)
        assertEquals(listOf(31_000L to "t-1"), alarms.scheduled)

        val secondSpec = SleepTimerSpec(token = "t-2", deadlineWallMs = 560_000L, triggerAtElapsedMs = 61_000L)
        controller.apply(secondSpec)
        assertEquals(secondSpec, controller.activeSpec)
        assertEquals(secondSpec, pendingMirror)
        assertEquals(1, clock.delayedTasks.size)
        assertEquals(60_000L, clock.delayedTasks[0].delayMs)
        assertTrue(alarms.cancelCount.get() >= 2)

        // 旧 token 误触发必须忽略
        clock.elapsedMs = 35_000L
        controller.handleTrigger("t-1")
        assertTrue(expired.isEmpty())
        assertEquals(secondSpec, controller.activeSpec)

        // 到期后原子清空并仅派发一次
        clock.elapsedMs = 61_000L
        clock.wallMs = 560_005L
        clock.delayedTasks.first().runnable.run()
        assertNull(controller.activeSpec)
        assertNull(pendingMirror)
        assertEquals(1, expired.size)
        assertEquals("t-2", expired[0].first.token)
        assertEquals(560_000L, expired[0].first.deadlineMs)
        assertEquals(560_005L, expired[0].first.firedAtMs)
        assertEquals(61_000L, expired[0].second)

        // 重复触发同 token 保持幂等
        controller.handleTrigger("t-2")
        assertEquals(1, expired.size)
    }

    @Test
    fun earlyWakeupReschedulesRemainingDelayWithoutPrematureExpiry() {
        val clock = FakeSchedulerClockPort(elapsedMs = 10_000L, wallMs = 200_000L)
        val alarms = FakeAlarmPort()
        val expired = mutableListOf<SleepTimerExpiredEvent>()
        val controller = SleepTimerController(
            schedulerClock = clock,
            alarmPort = alarms,
            isAlive = { true },
            onExpired = { event, _ -> expired.add(event) },
        )

        controller.apply(SleepTimerSpec(token = "early", deadlineWallMs = 240_000L, triggerAtElapsedMs = 50_000L))
        assertEquals(1, clock.delayedTasks.size)
        assertEquals(listOf(50_000L to "early"), alarms.scheduled)

        // AlarmManager 提前 12s 唤醒，不应触发暂停，而是同时复排主线程任务与兜底闹钟
        clock.elapsedMs = 38_000L
        controller.handleTrigger("early")
        assertTrue(expired.isEmpty())
        assertEquals(1, clock.delayedTasks.size)
        assertEquals(12_000L, clock.delayedTasks[0].delayMs)
        assertEquals(listOf(50_000L to "early", 50_000L to "early"), alarms.scheduled)

        // 到达目标时间后再触发并保持幂等
        clock.elapsedMs = 50_000L
        clock.wallMs = 240_000L
        clock.delayedTasks.first().runnable.run()
        assertEquals(1, expired.size)
        assertEquals("early", expired[0].token)
        assertNull(controller.activeSpec)

        controller.handleTrigger("early")
        assertEquals(1, expired.size)
    }

    @Test
    fun zeroDelayTriggersImmediatelyWithoutSchedulingAlarm() {
        val clock = FakeSchedulerClockPort(elapsedMs = 50_000L, wallMs = 300_000L)
        val alarms = FakeAlarmPort()
        val expired = mutableListOf<SleepTimerExpiredEvent>()
        val controller = SleepTimerController(
            schedulerClock = clock,
            alarmPort = alarms,
            isAlive = { true },
            onExpired = { event, _ -> expired.add(event) },
        )

        controller.apply(SleepTimerSpec(token = "now", deadlineWallMs = 300_000L, triggerAtElapsedMs = 45_000L))
        assertEquals(1, expired.size)
        assertEquals("now", expired[0].token)
        assertNull(controller.activeSpec)
        assertTrue(clock.delayedTasks.isEmpty())
        assertTrue(alarms.scheduled.isEmpty())
    }

    @Test
    fun postSetAndPostCancelDispatchToMainWhenCalledOffMainThread() {
        val clock = FakeSchedulerClockPort(onMainThread = false, elapsedMs = 2_000L)
        val alarms = FakeAlarmPort()
        var pendingMirror: SleepTimerSpec? = null
        val controller = SleepTimerController(
            schedulerClock = clock,
            alarmPort = alarms,
            isAlive = { true },
            onPendingSpecChanged = { pendingMirror = it },
            onExpired = { _, _ -> },
        )

        val spec = SleepTimerSpec(token = "bg", deadlineWallMs = 120_000L, triggerAtElapsedMs = 22_000L)
        controller.postSet(spec)
        assertNull(controller.activeSpec)
        assertEquals(1, clock.postedMain.size)

        clock.onMainThread = true
        clock.drainMain()
        assertEquals(spec, controller.activeSpec)
        assertEquals(spec, pendingMirror)

        clock.onMainThread = false
        controller.postCancel()
        assertEquals(1, clock.postedMain.size)

        clock.onMainThread = true
        clock.drainMain()
        assertNull(controller.activeSpec)
        assertNull(pendingMirror)
        assertTrue(clock.delayedTasks.isEmpty())
    }

    @Test
    fun deadServiceShortCircuitsApplyAndTrigger() {
        var alive = false
        val clock = FakeSchedulerClockPort(elapsedMs = 1_000L)
        val alarms = FakeAlarmPort()
        val expired = mutableListOf<SleepTimerExpiredEvent>()
        val controller = SleepTimerController(
            schedulerClock = clock,
            alarmPort = alarms,
            isAlive = { alive },
            onExpired = { event, _ -> expired.add(event) },
        )

        controller.apply(SleepTimerSpec(token = "dead", deadlineWallMs = 10_000L, triggerAtElapsedMs = 5_000L))
        assertNull(controller.activeSpec)
        assertTrue(clock.delayedTasks.isEmpty())

        alive = true
        controller.apply(SleepTimerSpec(token = "live", deadlineWallMs = 10_000L, triggerAtElapsedMs = 5_000L))
        alive = false
        clock.elapsedMs = 6_000L
        controller.handleTrigger("live")
        assertTrue(expired.isEmpty())
    }
}
