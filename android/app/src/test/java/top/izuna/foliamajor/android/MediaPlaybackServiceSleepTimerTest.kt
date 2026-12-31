package top.izuna.foliamajor.android

import android.app.Notification
import android.content.Intent
import android.support.v4.media.session.PlaybackStateCompat
import com.getcapacitor.JSObject
import com.getcapacitor.PluginCall
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import top.izuna.foliamajor.android.media.AppSleepTimerScheduler
import top.izuna.foliamajor.android.media.MediaPlaybackSchedulerClockPort
import top.izuna.foliamajor.android.media.MediaPlaybackService
import top.izuna.foliamajor.android.media.SleepTimerAlarmPort
import top.izuna.foliamajor.android.media.SleepTimerAlarmReceiver
import top.izuna.foliamajor.android.media.SleepTimerExpiredEvent
import top.izuna.foliamajor.android.media.SleepTimerSpec
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Future
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

// MediaPlaybackService 原生单活睡眠定时调度与 PluginMediaBridgeHandler 桥接契约的 JVM 单元测试。
class MediaPlaybackServiceSleepTimerTest {

    private data class ScheduledTask(
        val runnable: Runnable,
        val delayMs: Long,
        val targetElapsedMs: Long,
    )

    private class FakeSleepTimerService(
        var fakeElapsedMs: Long = 10_000L,
        var fakeWallMs: Long = 1_700_000_000_000L,
    ) : MediaPlaybackService() {
        val scheduledTasks = mutableListOf<ScheduledTask>()
        val scheduledAlarms = mutableListOf<Pair<Long, String>>()
        val cancelledAlarms = AtomicInteger(0)
        val publishedNotifications = AtomicInteger(0)
        val playbackStates = mutableListOf<Int>()

        override fun isOnMainThread(): Boolean = true

        override fun currentElapsedRealtimeMs(): Long = fakeElapsedMs

        override fun currentSleepTimerWallTimeMs(): Long = fakeWallMs

        override fun postToMain(runnable: Runnable) {
            runnable.run()
        }

        override fun postDelayedOnMain(runnable: Runnable, delayMs: Long) {
            scheduledTasks.add(ScheduledTask(runnable, delayMs, fakeElapsedMs + delayMs))
        }

        override fun removeMainCallback(runnable: Runnable) {
            scheduledTasks.removeAll { it.runnable === runnable }
        }

        override fun clearMainCallbacks() {
            scheduledTasks.clear()
        }

        override fun scheduleInexactSleepTimerAlarm(triggerAtElapsedMs: Long, token: String) {
            scheduledAlarms.add(triggerAtElapsedMs to token)
        }

        override fun cancelInexactSleepTimerAlarm() {
            cancelledAlarms.incrementAndGet()
        }

        override fun registerNoisyReceiver() = Unit

        override fun unregisterNoisyReceiver() = Unit

        override fun performSetPlaybackState(state: PlaybackStateCompat) {
            playbackStates.add(state.state)
        }

        override fun performBuildNotification(): Notification = Notification()

        override fun performStartForeground(notification: Notification) {
            isForeground = true
        }

        override fun performNotify(notification: Notification) {
            publishedNotifications.incrementAndGet()
        }

        override fun performStopForeground() {
            isForeground = false
        }

        override fun performCancelNotification() = Unit

        override fun performStopSelf() = Unit
    }

    private class CapturingPluginCall(
        methodName: String,
        data: JSObject = JSObject(),
    ) : PluginCall(null, "FoliaAndroid", "cb-sleep", methodName, data) {
        val resolveCount = AtomicInteger(0)
        val rejectCount = AtomicInteger(0)
        val rejectedMessage = AtomicReference<String?>()

        override fun resolve() {
            resolveCount.incrementAndGet()
        }

        override fun resolve(data: JSObject?) {
            resolveCount.incrementAndGet()
        }

        override fun reject(msg: String?) {
            rejectCount.incrementAndGet()
            rejectedMessage.set(msg)
        }

        override fun reject(msg: String?, ex: Exception?) {
            rejectCount.incrementAndGet()
            rejectedMessage.set(msg)
        }
    }

    @After
    fun tearDown() {
        AppSleepTimerScheduler.resetForTest()
        MediaPlaybackService.activeInstance = null
        MediaPlaybackService.pendingSleepTimerSpec = null
        MediaPlaybackService.actionListener = null
        MediaPlaybackService.sleepTimerExpiredListener = null
    }

    @Test
    fun keepsNativeAudioFocusDelegatedToWebView() {
        assertFalse(MediaPlaybackService.MANAGES_NATIVE_AUDIO_FOCUS)
    }

    @Test
    fun schedulesSingleActiveSleepTimerAndReplacesOldTokenWithoutFalsePause() {
        val service = FakeSleepTimerService(fakeElapsedMs = 1_000L, fakeWallMs = 100_000L)
        service.isPlaying = true
        service.isForeground = true
        MediaPlaybackService.activeInstance = service

        val expiredEvents = CopyOnWriteArrayList<SleepTimerExpiredEvent>()
        val mediaActions = CopyOnWriteArrayList<String>()
        MediaPlaybackService.sleepTimerExpiredListener = { expiredEvents.add(it) }
        MediaPlaybackService.actionListener = { action, _, _ -> mediaActions.add(action) }

        assertTrue(
            MediaPlaybackService.dispatchSetSleepTimer(
                deadlineWallMs = 130_000L,
                remainingMs = 30_000L,
                token = "token-old",
                elapsedNowMs = 1_000L,
            ),
        )
        assertEquals("token-old", service.activeSleepTimerSpec?.token)
        assertEquals(1, service.scheduledTasks.size)
        val oldRunnable = service.scheduledTasks.first().runnable

        // 连续修改时长覆盖为新 token，旧任务应彻底清除
        assertTrue(
            MediaPlaybackService.dispatchSetSleepTimer(
                deadlineWallMs = 160_000L,
                remainingMs = 60_000L,
                token = "token-new",
                elapsedNowMs = 1_000L,
            ),
        )
        assertEquals("token-new", service.activeSleepTimerSpec?.token)
        assertEquals(1, service.scheduledTasks.size)
        assertTrue(service.scheduledTasks.none { it.runnable === oldRunnable })
        assertTrue(service.cancelledAlarms.get() >= 1)

        // 模拟旧任务或旧广播在旧截止时间误触发，必须被忽略
        service.fakeElapsedMs = 31_000L
        service.handleSleepTimerTrigger("token-old")
        assertTrue(service.isPlaying)
        assertTrue(expiredEvents.isEmpty())
        assertTrue(mediaActions.isEmpty())

        // 推进到新截止时间触发到期
        service.fakeElapsedMs = 61_000L
        service.fakeWallMs = 160_000L
        service.scheduledTasks.first().runnable.run()

        assertFalse(service.isPlaying)
        assertNull(service.activeSleepTimerSpec)
        assertNull(MediaPlaybackService.pendingSleepTimerSpec)
        assertEquals(1, expiredEvents.size)
        assertEquals("token-new", expiredEvents[0].token)
        assertEquals(160_000L, expiredEvents[0].deadlineMs)
        assertEquals(listOf("pause"), mediaActions)
        assertTrue(service.playbackStates.contains(PlaybackStateCompat.STATE_PAUSED))
        // 触发锁释放宽限期调度
        assertTrue(service.scheduledTasks.any { it.runnable === service.deferredLockReleaseRunnable })

        // 重复触发同 token 不应再次派发
        service.handleSleepTimerTrigger("token-new")
        assertEquals(1, expiredEvents.size)
        assertEquals(1, mediaActions.size)
    }

    @Test
    fun cancelSleepTimerRemovesScheduledTaskAndPreventsExpiry() {
        val service = FakeSleepTimerService(fakeElapsedMs = 5_000L)
        service.isPlaying = true
        MediaPlaybackService.activeInstance = service

        val expiredEvents = CopyOnWriteArrayList<SleepTimerExpiredEvent>()
        MediaPlaybackService.sleepTimerExpiredListener = { expiredEvents.add(it) }

        MediaPlaybackService.dispatchSetSleepTimer(
            deadlineWallMs = 500_000L,
            remainingMs = 20_000L,
            token = "token-cancel",
            elapsedNowMs = 5_000L,
        )
        assertEquals(1, service.scheduledTasks.size)

        MediaPlaybackService.dispatchCancelSleepTimer()

        assertNull(service.activeSleepTimerSpec)
        assertNull(MediaPlaybackService.pendingSleepTimerSpec)
        assertTrue(service.scheduledTasks.isEmpty())

        service.fakeElapsedMs = 30_000L
        service.handleSleepTimerTrigger("token-cancel")
        assertTrue(service.isPlaying)
        assertTrue(expiredEvents.isEmpty())
    }

    @Test
    fun bridgeHandlerValidatesAndDispatchesSleepTimerMethodsAndDualChannelEvents() {
        val notifiedEvents = CopyOnWriteArrayList<Pair<String, JSObject>>()
        val runtime = PluginBridgeRuntime(
            notifyListenersInvoker = { name, payload, _ -> notifiedEvents.add(name to payload) },
        ).apply {
            isOnMainThreadOverride = { true }
            mainThreadPosterOverride = { it.run() }
            clockMsOverride = { 100_000L }
        }
        try {
            val capturedSet = AtomicReference<Triple<Long, Long, String>?>()
            val cancelCount = AtomicInteger(0)
            val handler = PluginMediaBridgeHandler(
                runtime = runtime,
                sleepTimerSetDispatcherOverride = { deadlineMs, remainingMs, token ->
                    capturedSet.set(Triple(deadlineMs, remainingMs, token))
                },
                sleepTimerCancelDispatcherOverride = {
                    cancelCount.incrementAndGet()
                },
            )

            val invalidCall = CapturingPluginCall(
                "setSleepTimer",
                JSObject().apply {
                    put("deadlineMs", 0.0)
                    put("token", "")
                },
            )
            handler.setSleepTimer(invalidCall)
            assertEquals(1, invalidCall.rejectCount.get())

            val validCall = CapturingPluginCall(
                "setSleepTimer",
                JSObject().apply {
                    put("deadlineMs", 160_000.0)
                    put("token", "sleep-1")
                },
            )
            handler.setSleepTimer(validCall)
            assertEquals(1, validCall.resolveCount.get())
            assertEquals(Triple(160_000L, 60_000L, "sleep-1"), capturedSet.get())

            val cancelCall = CapturingPluginCall("cancelSleepTimer")
            handler.cancelSleepTimer(cancelCall)
            assertEquals(1, cancelCall.resolveCount.get())
            assertEquals(1, cancelCount.get())

            handler.dispatchSleepTimerExpired(
                SleepTimerExpiredEvent(
                    token = "sleep-1",
                    deadlineMs = 160_000L,
                    firedAtMs = 160_005L,
                ),
            )
            assertEquals(1, notifiedEvents.size)
            assertEquals("sleepTimerExpired", notifiedEvents[0].first)
            assertEquals("sleep-1", notifiedEvents[0].second.getString("token"))
            assertEquals(160_000L, notifiedEvents[0].second.getLong("deadlineMs"))
            assertEquals(160_005L, notifiedEvents[0].second.getLong("firedAtMs"))
            assertNotNull(notifiedEvents[0].second.opt("seq"))

            val script = PluginMediaBridgeHandler.buildSleepTimerExpiredDispatchScript(
                seq = 7L,
                event = SleepTimerExpiredEvent("sleep-1", 160_000L, 160_005L),
            )
            assertTrue(script.contains(PluginMediaBridgeHandler.SLEEP_TIMER_EXPIRED_BROWSER_EVENT))
            assertTrue(script.contains("\"token\":\"sleep-1\""))
            assertTrue(script.contains("\"deadlineMs\":160000"))
            assertTrue(script.contains("\"firedAtMs\":160005"))
        } finally {
            runtime.shutdownExecutors()
        }
    }

    @Test
    fun earlyWakeupReschedulesServiceBackupAlarmAndDoesNotExpireEarly() {
        val service = FakeSleepTimerService(fakeElapsedMs = 10_000L, fakeWallMs = 200_000L)
        service.isPlaying = true
        MediaPlaybackService.activeInstance = service

        val expiredEvents = CopyOnWriteArrayList<SleepTimerExpiredEvent>()
        MediaPlaybackService.sleepTimerExpiredListener = { expiredEvents.add(it) }

        assertTrue(
            MediaPlaybackService.dispatchSetSleepTimer(
                deadlineWallMs = 250_000L,
                remainingMs = 50_000L,
                token = "early-service",
                elapsedNowMs = 10_000L,
            ),
        )
        assertEquals(listOf(60_000L to "early-service"), service.scheduledAlarms)

        service.fakeElapsedMs = 45_000L
        service.handleSleepTimerTrigger("early-service")
        assertTrue(expiredEvents.isEmpty())
        assertTrue(service.isPlaying)
        assertEquals(
            listOf(60_000L to "early-service", 60_000L to "early-service"),
            service.scheduledAlarms,
        )
    }

    @Test
    fun decoupledAppSchedulerWorksWithoutServiceSurvivesIdleDestroyAndFiresViaStaticReceiver() {
        var fakeElapsedMs = 5_000L
        var fakeWallMs = 500_000L
        val appDelayed = mutableListOf<Pair<Runnable, Long>>()
        val appAlarms = mutableListOf<Pair<Long, String>>()
        val appAlarmCancels = AtomicInteger(0)

        val clockPort = object : MediaPlaybackSchedulerClockPort {
            override fun isOnMainThread(): Boolean = true
            override fun postToMain(runnable: Runnable) = runnable.run()
            override fun postDelayedOnMain(runnable: Runnable, delayMs: Long) {
                appDelayed.add(runnable to delayMs)
            }
            override fun removeMainCallback(runnable: Runnable) {
                appDelayed.removeAll { it.first === runnable }
            }
            override fun currentElapsedRealtimeMs(): Long = fakeElapsedMs
            override fun currentWallTimeMs(): Long = fakeWallMs
            override fun currentSleepTimerWallTimeMs(): Long = fakeWallMs
            override fun submitStateSyncTask(task: Runnable): Future<*>? = null
        }
        val alarmPort = object : SleepTimerAlarmPort {
            override fun scheduleInexactSleepTimerAlarm(triggerAtElapsedMs: Long, token: String) {
                appAlarms.add(triggerAtElapsedMs to token)
            }
            override fun cancelInexactSleepTimerAlarm() {
                appAlarmCancels.incrementAndGet()
            }
        }
        AppSleepTimerScheduler.installPortsForTest(clockPort = clockPort, alarmPort = alarmPort)

        val expiredEvents = CopyOnWriteArrayList<SleepTimerExpiredEvent>()
        val mediaActions = CopyOnWriteArrayList<String>()
        MediaPlaybackService.sleepTimerExpiredListener = { expiredEvents.add(it) }
        MediaPlaybackService.actionListener = { action, _, _ -> mediaActions.add(action) }

        // 1. Service not running: dispatchSetSleepTimer immediately registers app-level delayed task & Doze alarm.
        assertNull(MediaPlaybackService.activeInstance)
        assertTrue(
            MediaPlaybackService.dispatchSetSleepTimer(
                deadlineWallMs = 530_000L,
                remainingMs = 30_000L,
                token = "pre-play",
                elapsedNowMs = 5_000L,
            ),
        )
        assertEquals("pre-play", AppSleepTimerScheduler.activeSpec?.token)
        assertEquals(1, appDelayed.size)
        assertEquals(30_000L, appDelayed[0].second)
        assertEquals(listOf(35_000L to "pre-play"), appAlarms)

        // Trigger via static SleepTimerAlarmReceiver at deadline when service is still not running.
        fakeElapsedMs = 35_000L
        fakeWallMs = 530_000L
        val alarmIntent = object : Intent() {
            override fun getAction(): String = MediaPlaybackService.ACTION_SLEEP_TIMER_EXPIRED
            override fun getStringExtra(name: String?): String? =
                if (name == MediaPlaybackService.EXTRA_SLEEP_TIMER_TOKEN) "pre-play" else null
        }
        SleepTimerAlarmReceiver().onReceive(null, alarmIntent)
        assertEquals(1, expiredEvents.size)
        assertEquals("pre-play", expiredEvents[0].token)
        assertEquals(listOf("pause"), mediaActions)
        assertNull(AppSleepTimerScheduler.activeSpec)
        assertNull(MediaPlaybackService.pendingSleepTimerSpec)

        // 2. Service running -> idle initiateStop & onDestroy must NOT wipe out an active sleep timer.
        val service = FakeSleepTimerService(fakeElapsedMs = 40_000L, fakeWallMs = 600_000L)
        service.isPlaying = false
        MediaPlaybackService.activeInstance = service
        assertTrue(
            MediaPlaybackService.dispatchSetSleepTimer(
                deadlineWallMs = 660_000L,
                remainingMs = 60_000L,
                token = "survive-destroy",
                elapsedNowMs = 40_000L,
            ),
        )
        service.initiateStop(satisfyPendingForeground = false)
        service.onDestroy()

        assertEquals("survive-destroy", MediaPlaybackService.pendingSleepTimerSpec?.token)
        assertEquals("survive-destroy", AppSleepTimerScheduler.activeSpec?.token)
        assertTrue(appAlarms.any { it.second == "survive-destroy" })

        // 3. Explicit dispatchClear atomically cancels the surviving app-level sleep timer.
        MediaPlaybackService.dispatchClear(null)
        assertNull(MediaPlaybackService.pendingSleepTimerSpec)
        assertNull(AppSleepTimerScheduler.activeSpec)
        assertTrue(appDelayed.isEmpty())
        assertTrue(appAlarmCancels.get() >= 1)
    }
}
