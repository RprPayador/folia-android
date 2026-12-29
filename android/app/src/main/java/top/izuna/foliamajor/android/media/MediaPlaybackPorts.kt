package top.izuna.foliamajor.android.media

import java.util.concurrent.ExecutorService
import java.util.concurrent.Future
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.ThreadFactory
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

// MediaPlaybackService 组合协作者使用的调度、时钟、闹钟端口接口与单线程守护执行器工厂。

internal interface MediaPlaybackSchedulerClockPort {
    fun isOnMainThread(): Boolean

    fun postToMain(runnable: Runnable)

    fun postDelayedOnMain(runnable: Runnable, delayMs: Long)

    fun removeMainCallback(runnable: Runnable)

    fun currentElapsedRealtimeMs(): Long

    fun currentWallTimeMs(): Long

    fun currentSleepTimerWallTimeMs(): Long

    fun submitStateSyncTask(task: Runnable): Future<*>?
}

internal interface SleepTimerAlarmPort {
    fun scheduleInexactSleepTimerAlarm(triggerAtElapsedMs: Long, token: String)

    fun cancelInexactSleepTimerAlarm()
}

internal fun createSingleDaemonExecutor(
    threadNamePrefix: String,
    queueCapacity: Int = 8,
): ExecutorService {
    val threadSeq = AtomicInteger(0)
    return ThreadPoolExecutor(
        1,
        1,
        30L,
        TimeUnit.SECONDS,
        LinkedBlockingQueue(queueCapacity),
        ThreadFactory { runnable ->
            Thread(runnable, "$threadNamePrefix-${threadSeq.incrementAndGet()}").apply {
                isDaemon = true
            }
        },
    ).apply {
        allowCoreThreadTimeOut(true)
    }
}
