package top.izuna.foliamajor.android.media

import android.app.Notification
import android.content.Context
import android.content.ContextWrapper
import android.content.Intent
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.Future

// MediaNotificationActionReceiver 纯 JVM 单元测试：覆盖空参守卫、运行态路由与默认通知管理器异常吸收。
class MediaNotificationActionReceiverTest {

    private class RecordingIntent(private val customAction: String?) : Intent() {
        override fun getAction(): String? = customAction
    }

    private class RunningHarnessService : MediaPlaybackService() {
        var stopSelfCount: Int = 0
        var stopForegroundCount: Int = 0

        override fun isOnMainThread(): Boolean = true
        override fun postToMain(runnable: Runnable) = runnable.run()
        override fun postDelayedOnMain(runnable: Runnable, delayMs: Long) = Unit
        override fun removeMainCallback(runnable: Runnable) = Unit
        override fun clearMainCallbacks() = Unit
        override fun registerNoisyReceiver() = Unit
        override fun unregisterNoisyReceiver() = Unit
        override fun scheduleInexactSleepTimerAlarm(triggerAtElapsedMs: Long, token: String) = Unit
        override fun cancelInexactSleepTimerAlarm() = Unit
        override fun submitStateSyncTask(task: Runnable): Future<*>? {
            task.run()
            return null
        }
        override fun performBuildNotification(): Notification = Notification()
        override fun performNotify(notification: Notification) = Unit
        override fun performStartForeground(notification: Notification) = Unit
        override fun performStopForeground() {
            stopForegroundCount++
        }
        override fun performDetachForeground() = Unit
        override fun performStopSelf() {
            stopSelfCount++
        }
        override fun performSetPlaybackState(state: android.support.v4.media.session.PlaybackStateCompat) = Unit
        override fun performSetMediaSessionActive(active: Boolean) = Unit
        override fun performCancelNotification() = Unit
    }

    @Test
    fun onReceiveIgnoresNullContextNullIntentAndNullAction() {
        val previousActive = MediaPlaybackService.activeInstance
        val previousListener = MediaPlaybackService.actionListener
        val previousCanceller = MediaNotificationActionReceiver.notificationCancellerOverride
        try {
            val receivedActions = mutableListOf<String>()
            val cancelledIds = mutableListOf<Int>()
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.activeInstance = null
            MediaPlaybackService.actionListener = { action, _, _ -> receivedActions.add(action) }
            MediaNotificationActionReceiver.notificationCancellerOverride = { _, id -> cancelledIds.add(id) }

            val receiver = MediaNotificationActionReceiver()
            val ctx = ContextWrapper(null)

            receiver.onReceive(null, RecordingIntent(MediaPlaybackService.ACTION_CLOSE))
            receiver.onReceive(ctx, null)
            receiver.onReceive(ctx, RecordingIntent(null))

            assertTrue(receivedActions.isEmpty())
            assertTrue(cancelledIds.isEmpty())
            assertFalse(MediaPlaybackService.dismissedByUser)
        } finally {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.activeInstance = previousActive
            MediaPlaybackService.actionListener = previousListener
            MediaNotificationActionReceiver.notificationCancellerOverride = previousCanceller
        }
    }

    @Test
    fun onReceiveRoutesKnownControlActionsAndIgnoresUnknownActionWhenServiceAlive() {
        val previousActive = MediaPlaybackService.activeInstance
        val previousListener = MediaPlaybackService.actionListener
        val previousCanceller = MediaNotificationActionReceiver.notificationCancellerOverride
        try {
            val receivedActions = mutableListOf<String>()
            val cancelledIds = mutableListOf<Int>()
            val service = RunningHarnessService()
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.activeInstance = service
            MediaPlaybackService.actionListener = { action, _, _ -> receivedActions.add(action) }
            MediaNotificationActionReceiver.notificationCancellerOverride = { _, id -> cancelledIds.add(id) }

            val receiver = MediaNotificationActionReceiver()
            val ctx = ContextWrapper(null)

            val expectedPairs = listOf(
                MediaPlaybackService.ACTION_PLAY to "play",
                MediaPlaybackService.ACTION_PAUSE to "pause",
                MediaPlaybackService.ACTION_TOGGLE to "play",
                MediaPlaybackService.ACTION_NEXT to "next",
                MediaPlaybackService.ACTION_PREVIOUS to "previous",
                MediaPlaybackService.ACTION_CLOSE to "close",
            )
            assertEquals("toggle", MediaPlaybackService.resolveControlActionFromIntentAction(MediaPlaybackService.ACTION_TOGGLE))
            for ((intentAction, _) in expectedPairs) {
                receiver.onReceive(ctx, RecordingIntent(intentAction))
            }
            receiver.onReceive(ctx, RecordingIntent("top.izuna.foliamajor.android.action.UNKNOWN"))

            assertEquals(expectedPairs.map { it.second }, receivedActions)
            assertTrue("Running service should not trigger cold-start notification cancel", cancelledIds.isEmpty())
        } finally {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.activeInstance = previousActive
            MediaPlaybackService.actionListener = previousListener
            MediaNotificationActionReceiver.notificationCancellerOverride = previousCanceller
        }
    }

    @Test
    fun onReceiveRoutesActionClearToPostClearWhenServiceAlive() {
        val previousActive = MediaPlaybackService.activeInstance
        val previousListener = MediaPlaybackService.actionListener
        val previousCanceller = MediaNotificationActionReceiver.notificationCancellerOverride
        try {
            val cancelledIds = mutableListOf<Int>()
            val service = RunningHarnessService()
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.activeInstance = service
            MediaPlaybackService.actionListener = null
            MediaNotificationActionReceiver.notificationCancellerOverride = { _, id -> cancelledIds.add(id) }

            assertTrue(service.isAliveForUpdates())
            val receiver = MediaNotificationActionReceiver()
            receiver.onReceive(ContextWrapper(null), RecordingIntent(MediaPlaybackService.ACTION_CLEAR))

            assertFalse("postClear must mark running service as stopping", service.isAliveForUpdates())
            assertEquals(1, service.stopSelfCount)
            assertTrue("Running service clear should not use cold-start canceller", cancelledIds.isEmpty())
        } finally {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.activeInstance = previousActive
            MediaPlaybackService.actionListener = previousListener
            MediaNotificationActionReceiver.notificationCancellerOverride = previousCanceller
        }
    }

    @Test
    fun cancelNotificationSafelyAbsorbsSecurityIllegalStateAndIllegalArgumentExceptions() {
        val previousActive = MediaPlaybackService.activeInstance
        val previousCanceller = MediaNotificationActionReceiver.notificationCancellerOverride
        try {
            MediaPlaybackService.activeInstance = null
            MediaNotificationActionReceiver.notificationCancellerOverride = null

            val exceptions = listOf(
                SecurityException("notification permission denied"),
                IllegalStateException("notification service unavailable"),
                IllegalArgumentException("invalid notification service argument"),
            )
            for (err in exceptions) {
                MediaPlaybackService.resetCloseDismissal()
                var systemServiceRequested = false
                val throwingContext = object : ContextWrapper(null) {
                    override fun getSystemService(name: String): Any? {
                        if (name == Context.NOTIFICATION_SERVICE) {
                            systemServiceRequested = true
                            throw err
                        }
                        return null
                    }
                }
                MediaNotificationActionReceiver.handleAction(throwingContext, MediaPlaybackService.ACTION_CLOSE)
                assertTrue(systemServiceRequested)
                assertTrue(MediaPlaybackService.dismissedByUser)
            }
        } finally {
            MediaPlaybackService.resetCloseDismissal()
            MediaPlaybackService.activeInstance = previousActive
            MediaNotificationActionReceiver.notificationCancellerOverride = previousCanceller
        }
    }
}
