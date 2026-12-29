package top.izuna.foliamajor.android.media

// 原生睡眠定时任务规格与到期事件模型。

internal data class SleepTimerSpec(
    val token: String,
    val deadlineWallMs: Long,
    val triggerAtElapsedMs: Long,
)

data class SleepTimerExpiredEvent(
    val token: String,
    val deadlineMs: Long,
    val firedAtMs: Long,
)
