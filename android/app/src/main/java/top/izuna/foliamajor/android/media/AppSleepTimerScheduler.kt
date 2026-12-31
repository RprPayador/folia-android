package top.izuna.foliamajor.android.media

import android.app.AlarmManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Log
import java.util.concurrent.Future

// 应用级睡眠定时调度器：生命周期独立于 MediaPlaybackService，支持未启服预设、服务空闲销毁后存续及 Doze 模式唤醒。
internal object AppSleepTimerScheduler {
    private const val TAG = MediaPlaybackService.TAG

    @Volatile
    private var appContext: Context? = null

    @Volatile
    private var activeAlarmIntent: PendingIntent? = null

    @Volatile
    private var schedulerClockOverride: MediaPlaybackSchedulerClockPort? = null

    @Volatile
    private var alarmPortOverride: SleepTimerAlarmPort? = null

    @Volatile
    internal var alarmSchedulerOverride: ((AlarmManager, Long, PendingIntent) -> Unit)? = null

    private val defaultMainHandlerLock = Any()

    @Volatile
    private var defaultMainHandler: Handler? = null

    private fun resolveMainHandler(): Handler? {
        defaultMainHandler?.let { return it }
        val mainLooper = Looper.getMainLooper() ?: return null
        return synchronized(defaultMainHandlerLock) {
            defaultMainHandler ?: Handler(mainLooper).also { defaultMainHandler = it }
        }
    }

    private val defaultClockPort = object : MediaPlaybackSchedulerClockPort {
        override fun isOnMainThread(): Boolean {
            val mainLooper = Looper.getMainLooper() ?: return true
            return Looper.myLooper() == mainLooper
        }

        override fun postToMain(runnable: Runnable) {
            val handler = resolveMainHandler()
            if (handler != null) {
                handler.post(runnable)
            } else {
                runnable.run()
            }
        }

        override fun postDelayedOnMain(runnable: Runnable, delayMs: Long) {
            resolveMainHandler()?.postDelayed(runnable, delayMs)
        }

        override fun removeMainCallback(runnable: Runnable) {
            resolveMainHandler()?.removeCallbacks(runnable)
        }

        override fun currentElapsedRealtimeMs(): Long = SystemClock.elapsedRealtime()

        override fun currentWallTimeMs(): Long = System.currentTimeMillis()

        override fun currentSleepTimerWallTimeMs(): Long = System.currentTimeMillis()

        override fun submitStateSyncTask(task: Runnable): Future<*>? = null
    }

    private val defaultAlarmPort = object : SleepTimerAlarmPort {
        override fun scheduleInexactSleepTimerAlarm(triggerAtElapsedMs: Long, token: String) {
            val ctx = appContext ?: return
            val alarmManager = try {
                ctx.getSystemService(Context.ALARM_SERVICE) as? AlarmManager
            } catch (err: SecurityException) {
                Log.w(TAG, "[AppSleepTimerScheduler] Failed to obtain AlarmManager (${err.javaClass.simpleName})")
                null
            } catch (err: IllegalStateException) {
                Log.w(TAG, "[AppSleepTimerScheduler] Failed to obtain AlarmManager (${err.javaClass.simpleName})")
                null
            } catch (err: IllegalArgumentException) {
                Log.w(TAG, "[AppSleepTimerScheduler] Failed to obtain AlarmManager (${err.javaClass.simpleName})")
                null
            } ?: return
            try {
                val intent = buildSleepTimerAlarmIntent(ctx, token)
                val pendingIntent = PendingIntent.getBroadcast(
                    ctx,
                    MediaPlaybackService.SLEEP_TIMER_ALARM_REQUEST_CODE,
                    intent,
                    PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
                )
                activeAlarmIntent = pendingIntent
                performScheduleSleepTimerAlarm(alarmManager, triggerAtElapsedMs, pendingIntent)
            } catch (err: SecurityException) {
                Log.w(
                    TAG,
                    "[AppSleepTimerScheduler] Failed to schedule Doze-compatible sleep timer alarm (${err.javaClass.simpleName})",
                )
            } catch (err: IllegalStateException) {
                Log.w(
                    TAG,
                    "[AppSleepTimerScheduler] Failed to schedule Doze-compatible sleep timer alarm (${err.javaClass.simpleName})",
                )
            } catch (err: IllegalArgumentException) {
                Log.w(
                    TAG,
                    "[AppSleepTimerScheduler] Failed to schedule Doze-compatible sleep timer alarm (${err.javaClass.simpleName})",
                )
            }
        }

        override fun cancelInexactSleepTimerAlarm() {
            val ctx = appContext
            val stored = activeAlarmIntent
            activeAlarmIntent = null
            val pendingIntent = stored ?: if (ctx != null) {
                try {
                    PendingIntent.getBroadcast(
                        ctx,
                        MediaPlaybackService.SLEEP_TIMER_ALARM_REQUEST_CODE,
                        buildSleepTimerAlarmIntent(ctx, token = ""),
                        PendingIntent.FLAG_NO_CREATE or PendingIntent.FLAG_IMMUTABLE,
                    )
                } catch (err: SecurityException) {
                    Log.w(
                        TAG,
                        "[AppSleepTimerScheduler] Failed to look up existing sleep timer alarm (${err.javaClass.simpleName})",
                    )
                    null
                } catch (err: IllegalStateException) {
                    Log.w(
                        TAG,
                        "[AppSleepTimerScheduler] Failed to look up existing sleep timer alarm (${err.javaClass.simpleName})",
                    )
                    null
                } catch (err: IllegalArgumentException) {
                    Log.w(
                        TAG,
                        "[AppSleepTimerScheduler] Failed to look up existing sleep timer alarm (${err.javaClass.simpleName})",
                    )
                    null
                }
            } else {
                null
            }
            if (pendingIntent == null || ctx == null) return
            try {
                val alarmManager = ctx.getSystemService(Context.ALARM_SERVICE) as? AlarmManager
                alarmManager?.cancel(pendingIntent)
                pendingIntent.cancel()
            } catch (err: SecurityException) {
                Log.w(TAG, "[AppSleepTimerScheduler] Failed to cancel sleep timer alarm (${err.javaClass.simpleName})")
            } catch (err: IllegalStateException) {
                Log.w(TAG, "[AppSleepTimerScheduler] Failed to cancel sleep timer alarm (${err.javaClass.simpleName})")
            } catch (err: IllegalArgumentException) {
                Log.w(TAG, "[AppSleepTimerScheduler] Failed to cancel sleep timer alarm (${err.javaClass.simpleName})")
            }
        }
    }

    private val delegatingClockPort = object : MediaPlaybackSchedulerClockPort {
        private fun active(): MediaPlaybackSchedulerClockPort = schedulerClockOverride ?: defaultClockPort

        override fun isOnMainThread(): Boolean = active().isOnMainThread()
        override fun postToMain(runnable: Runnable) = active().postToMain(runnable)
        override fun postDelayedOnMain(runnable: Runnable, delayMs: Long) = active().postDelayedOnMain(runnable, delayMs)
        override fun removeMainCallback(runnable: Runnable) = active().removeMainCallback(runnable)
        override fun currentElapsedRealtimeMs(): Long = active().currentElapsedRealtimeMs()
        override fun currentWallTimeMs(): Long = active().currentWallTimeMs()
        override fun currentSleepTimerWallTimeMs(): Long = active().currentSleepTimerWallTimeMs()
        override fun submitStateSyncTask(task: Runnable): Future<*>? = active().submitStateSyncTask(task)
    }

    private val delegatingAlarmPort = object : SleepTimerAlarmPort {
        override fun scheduleInexactSleepTimerAlarm(triggerAtElapsedMs: Long, token: String) {
            (alarmPortOverride ?: defaultAlarmPort).scheduleInexactSleepTimerAlarm(triggerAtElapsedMs, token)
        }

        override fun cancelInexactSleepTimerAlarm() {
            (alarmPortOverride ?: defaultAlarmPort).cancelInexactSleepTimerAlarm()
        }
    }

    private val controller = SleepTimerController(
        schedulerClock = delegatingClockPort,
        alarmPort = delegatingAlarmPort,
        isAlive = { true },
        onPendingSpecChanged = { spec -> MediaPlaybackService.pendingSleepTimerSpec = spec },
        onExpired = { event, nowElapsedMs ->
            MediaPlaybackService.dispatchAppSleepTimerExpired(event, nowElapsedMs)
        },
    )

    internal val activeSpec: SleepTimerSpec?
        get() = controller.activeSpec

    internal fun buildSleepTimerAlarmIntent(
        context: Context,
        token: String,
        intentFactory: (Context) -> Intent = { ctx -> Intent(ctx, SleepTimerAlarmReceiver::class.java) },
    ): Intent = intentFactory(context).apply {
        action = MediaPlaybackService.ACTION_SLEEP_TIMER_EXPIRED
        setPackage(context.packageName)
        if (token.isNotEmpty()) {
            putExtra(MediaPlaybackService.EXTRA_SLEEP_TIMER_TOKEN, token)
        }
    }

    internal fun performScheduleSleepTimerAlarm(
        alarmManager: AlarmManager,
        triggerAtElapsedMs: Long,
        pendingIntent: PendingIntent,
    ) {
        val override = alarmSchedulerOverride
        if (override != null) {
            override.invoke(alarmManager, triggerAtElapsedMs, pendingIntent)
            return
        }
        alarmManager.setAndAllowWhileIdle(
            AlarmManager.ELAPSED_REALTIME_WAKEUP,
            triggerAtElapsedMs,
            pendingIntent,
        )
    }

    private fun rememberContext(context: Context?) {
        if (context == null) return
        val resolved = try {
            context.applicationContext ?: context
        } catch (err: SecurityException) {
            Log.w(TAG, "[AppSleepTimerScheduler] Failed to resolve applicationContext (${err.javaClass.simpleName})")
            context
        } catch (err: IllegalStateException) {
            Log.w(TAG, "[AppSleepTimerScheduler] Failed to resolve applicationContext (${err.javaClass.simpleName})")
            context
        } catch (err: UnsupportedOperationException) {
            Log.w(TAG, "[AppSleepTimerScheduler] Failed to resolve applicationContext (${err.javaClass.simpleName})")
            context
        }
        appContext = resolved
    }

    internal fun schedule(spec: SleepTimerSpec, context: Context? = null): Boolean {
        rememberContext(context)
        return try {
            controller.postSet(spec)
            true
        } catch (err: SecurityException) {
            Log.w(TAG, "[AppSleepTimerScheduler] Failed to schedule sleep timer (${err.javaClass.simpleName})")
            false
        } catch (err: IllegalStateException) {
            Log.w(TAG, "[AppSleepTimerScheduler] Failed to schedule sleep timer (${err.javaClass.simpleName})")
            false
        } catch (err: IllegalArgumentException) {
            Log.w(TAG, "[AppSleepTimerScheduler] Failed to schedule sleep timer (${err.javaClass.simpleName})")
            false
        }
    }

    internal fun cancel(clearPending: Boolean, context: Context? = null) {
        rememberContext(context)
        if (clearPending) {
            controller.postCancel()
        } else if (delegatingClockPort.isOnMainThread()) {
            controller.cancel(clearPending = false)
        } else {
            delegatingClockPort.postToMain(Runnable { controller.cancel(clearPending = false) })
        }
    }

    internal fun handleTrigger(expectedToken: String, context: Context? = null) {
        rememberContext(context)
        if (delegatingClockPort.isOnMainThread()) {
            controller.handleTrigger(expectedToken)
        } else {
            delegatingClockPort.postToMain(Runnable { controller.handleTrigger(expectedToken) })
        }
    }

    internal fun installPortsForTest(
        clockPort: MediaPlaybackSchedulerClockPort? = null,
        alarmPort: SleepTimerAlarmPort? = null,
    ) {
        schedulerClockOverride = clockPort
        alarmPortOverride = alarmPort
    }

    internal fun resetForTest() {
        controller.cancel(clearPending = false)
        activeAlarmIntent = null
        appContext = null
        schedulerClockOverride = null
        alarmPortOverride = null
        alarmSchedulerOverride = null
    }
}
