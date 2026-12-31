package top.izuna.foliamajor.android.media

// 原生单活睡眠定时协作者，通过组合端口调度主线程延迟任务与非精确 AlarmManager 兜底并防重触发。

internal class SleepTimerController(
    private val schedulerClock: MediaPlaybackSchedulerClockPort,
    private val alarmPort: SleepTimerAlarmPort,
    private val isAlive: () -> Boolean,
    private val onPendingSpecChanged: (SleepTimerSpec?) -> Unit = {},
    private val onExpired: (event: SleepTimerExpiredEvent, nowElapsedMs: Long) -> Unit,
) {
    @Volatile
    var activeSpec: SleepTimerSpec? = null

    private var activeRunnable: Runnable? = null

    fun postSet(spec: SleepTimerSpec) {
        if (schedulerClock.isOnMainThread()) {
            apply(spec)
        } else {
            schedulerClock.postToMain(Runnable { apply(spec) })
        }
    }

    fun postCancel() {
        if (schedulerClock.isOnMainThread()) {
            cancel(clearPending = true)
        } else {
            schedulerClock.postToMain(Runnable { cancel(clearPending = true) })
        }
    }

    /** 覆盖挂载单活睡眠定时规格；若已到达截止时间则立即触发到期。 */
    fun apply(spec: SleepTimerSpec) {
        if (!isAlive()) return
        cancel(clearPending = false)
        activeSpec = spec
        onPendingSpecChanged(spec)
        val nowElapsedMs = schedulerClock.currentElapsedRealtimeMs()
        val delayMs = (spec.triggerAtElapsedMs - nowElapsedMs).coerceAtLeast(0L)
        if (delayMs == 0L) {
            handleTrigger(spec.token)
            return
        }
        val runnable = Runnable { handleTrigger(spec.token) }
        activeRunnable = runnable
        schedulerClock.postDelayedOnMain(runnable, delayMs)
        alarmPort.scheduleInexactSleepTimerAlarm(spec.triggerAtElapsedMs, spec.token)
    }

    fun cancel(clearPending: Boolean) {
        activeRunnable?.let { schedulerClock.removeMainCallback(it) }
        activeRunnable = null
        alarmPort.cancelInexactSleepTimerAlarm()
        activeSpec = null
        if (clearPending) {
            onPendingSpecChanged(null)
        }
    }

    /** 校验 token 与单调时钟，提前唤醒时自动复排，到期时原子清空单活状态并派发到期回调。 */
    fun handleTrigger(expectedToken: String) {
        if (!isAlive()) return
        val current = activeSpec ?: return
        if (current.token != expectedToken) return
        val nowElapsedMs = schedulerClock.currentElapsedRealtimeMs()
        val remainingMs = current.triggerAtElapsedMs - nowElapsedMs
        if (remainingMs > 0L) {
            activeRunnable?.let { schedulerClock.removeMainCallback(it) }
            val rescheduled = Runnable { handleTrigger(current.token) }
            activeRunnable = rescheduled
            schedulerClock.postDelayedOnMain(rescheduled, remainingMs)
            alarmPort.scheduleInexactSleepTimerAlarm(current.triggerAtElapsedMs, current.token)
            return
        }

        // 原子清除当前单活睡眠定时，防止 Handler 与 AlarmManager 重复触发。
        cancel(clearPending = true)

        val event = SleepTimerExpiredEvent(
            token = current.token,
            deadlineMs = current.deadlineWallMs,
            firedAtMs = schedulerClock.currentSleepTimerWallTimeMs(),
        )
        onExpired(event, nowElapsedMs)
    }
}
